"""
cartesia-js edge relay — runs a TypeScript Line agent on Cartesia's managed edge.

Cartesia's builder currently requires a Python Line project, so this file IS
one: a genuine `VoiceAgentApp`. Its only job is to relay each conversation to
the real agent — agent.js, your bundled TypeScript agent running on a Bun
runtime downloaded at first boot — speaking the same Line wire protocol over
localhost. Python for the builder, TypeScript for the brain.

Staged automatically by `cartesia-js/bin/deploy.ts`; you never edit this file.
If Cartesia ships first-class JS deploys, it disappears.

References:
  Agent protocol / run filters:  line/agent.py, line/voice_agent_app.py
  Wire message schemas:          line/_harness_types.py
"""

import asyncio
import atexit
import json
import os
import platform
import stat
import subprocess
import urllib.request
import zipfile
from typing import AsyncIterable, Optional

import aiohttp
from loguru import logger

from line import TurnEnv
from line.events import (
    AgentEndCall,
    AgentSendDtmf,
    AgentSendText,
    AgentToolCalled,
    AgentToolReturned,
    AgentTransferCall,
    CallEnded,
    CallStarted,
    InputEvent,
    LogMessage,
    LogMetric,
    UserDtmfSent,
    UserTurnEnded,
    UserTurnStarted,
)
from line.voice_agent_app import AgentEnv, CallRequest, VoiceAgentApp

WORKDIR = os.path.dirname(os.path.abspath(__file__))
INTERNAL_PORT = int(os.environ.get("BUN_INTERNAL_PORT", "8091"))
BUN_VERSION = os.environ.get("BUN_VERSION", "1.3.14")  # pinned for reproducible cold starts
TURN_SENTINEL = "agent_turn_ms"  # cartesia-js emits this metric at the end of every turn

# ---------------------------------------------------------------------------
# Bun bootstrap (lazy, once per container)
# ---------------------------------------------------------------------------

_bun_proc: Optional[subprocess.Popen] = None
_bun_lock = asyncio.Lock()


def _bun_target() -> str:
    machine = platform.machine().lower()
    arch = "aarch64" if machine in ("arm64", "aarch64") else "x64"
    if platform.system().lower() == "darwin":
        return f"bun-darwin-{arch}"
    musl = os.path.exists(f"/lib/ld-musl-{machine}.so.1")
    return f"bun-linux-{arch}-musl" if musl else f"bun-linux-{arch}"


def _ensure_bun_binary() -> str:
    target = _bun_target()
    bun_path = os.path.join(WORKDIR, ".bun-runtime", target, "bun")
    if os.path.exists(bun_path):
        return bun_path
    urls = [
        f"https://github.com/oven-sh/bun/releases/download/bun-v{BUN_VERSION}/{target}.zip",
        # Fallback if the pinned tag/asset ever disappears.
        f"https://github.com/oven-sh/bun/releases/latest/download/{target}.zip",
    ]
    zip_path = os.path.join(WORKDIR, "bun.zip")
    last_error: Exception | None = None
    for url in urls:
        try:
            logger.info(f"[relay] downloading bun: {url}")
            urllib.request.urlretrieve(url, zip_path)
            break
        except Exception as err:  # 404 on a bad pin, transient network, ...
            logger.warning(f"[relay] bun download failed ({err}); trying fallback")
            last_error = err
    else:
        raise RuntimeError(f"could not download bun for {target}") from last_error
    with zipfile.ZipFile(zip_path) as zf:
        zf.extractall(os.path.join(WORKDIR, ".bun-runtime"))
    os.remove(zip_path)
    os.chmod(bun_path, os.stat(bun_path).st_mode | stat.S_IEXEC)
    return bun_path


def _terminate_bun() -> None:
    if _bun_proc is not None and _bun_proc.poll() is None:
        _bun_proc.terminate()


atexit.register(_terminate_bun)


async def _ensure_bun_running() -> None:
    global _bun_proc
    async with _bun_lock:
        if _bun_proc is not None and _bun_proc.poll() is None:
            return
        loop = asyncio.get_running_loop()
        bun = await loop.run_in_executor(None, _ensure_bun_binary)
        env = {**os.environ, "PORT": str(INTERNAL_PORT)}
        logger.info(f"[relay] starting bun agent on :{INTERNAL_PORT}")
        _bun_proc = subprocess.Popen([bun, os.path.join(WORKDIR, "agent.js")], env=env)
        async with aiohttp.ClientSession() as session:
            for _ in range(120):
                try:
                    async with session.get(
                        f"http://127.0.0.1:{INTERNAL_PORT}/status",
                        timeout=aiohttp.ClientTimeout(total=1),
                    ) as res:
                        if res.status == 200:
                            logger.info("[relay] bun agent healthy")
                            return
                except aiohttp.ClientError:
                    pass
                await asyncio.sleep(0.5)
        raise RuntimeError("bun agent failed to become healthy")


# ---------------------------------------------------------------------------
# The relay agent: one instance per call, one WS to the Bun agent
# ---------------------------------------------------------------------------

class JsBridgeAgent:
    """A Line Agent that forwards the conversation to the local JS agent."""

    def __init__(self, call_request: CallRequest):
        self.call_request = call_request
        self.session: Optional[aiohttp.ClientSession] = None
        self.ws: Optional[aiohttp.ClientWebSocketResponse] = None
        self._cancel_notify: Optional[asyncio.Task] = None

    async def _connect(self) -> None:
        if self.ws is not None and not self.ws.closed:
            return
        await _ensure_bun_running()
        if self.session is None or self.session.closed:
            self.session = aiohttp.ClientSession()

        cr = self.call_request
        body = {
            "call_id": cr.call_id,
            "from_": cr.from_,
            "to": cr.to,
            "agent_call_id": cr.agent_call_id,
            "agent": cr.agent.model_dump(),
            "metadata": cr.metadata or {},
        }
        async with self.session.post(f"http://127.0.0.1:{INTERNAL_PORT}/chats", json=body) as resp:
            resp.raise_for_status()
            chat = await resp.json()

        ws_url = chat.get("websocket_url", "/ws")
        self.ws = await self.session.ws_connect(f"ws://127.0.0.1:{INTERNAL_PORT}{ws_url}")
        await self.ws.send_json({
            "type": "start",
            "call_id": cr.call_id,
            "from": cr.from_,
            "to": cr.to,
            "agent_call_id": cr.agent_call_id,
            "agent": cr.agent.model_dump(),
            "metadata": cr.metadata or {},
            "agent_token": cr.agent_token,
            "api_base_url": cr.api_base_url,
        })

    async def process(self, env: TurnEnv, event: InputEvent) -> AsyncIterable:
        if isinstance(event, CallEnded):
            await self._cleanup()
            return

        await self._connect()
        assert self.ws is not None

        try:
            if isinstance(event, UserTurnEnded):
                text = " ".join(getattr(c, "content", "") for c in event.content if getattr(c, "content", ""))
                if not text:
                    return  # noise-only turn; the JS runner skips these too
                await self.ws.send_json({"type": "message", "content": text})
                await self.ws.send_json({"type": "user_state", "value": "idle"})
            elif isinstance(event, UserDtmfSent):
                await self.ws.send_json({"type": "dtmf", "button": event.button})
                return  # JS accumulates DTMF into the next turn; nothing to drain
            elif not isinstance(event, CallStarted):
                return

            async for out in self._drain_turn():
                yield out
        except asyncio.CancelledError:
            # Barge-in: tell the JS agent to cancel its in-flight turn too.
            # Hold the task reference so it can't be GC'd before running.
            self._cancel_notify = asyncio.ensure_future(self._notify_cancel())
            raise

    async def _notify_cancel(self) -> None:
        try:
            if self.ws is not None and not self.ws.closed:
                await self.ws.send_json({"type": "user_state", "value": "speaking"})
        except Exception:
            pass  # socket raced closed; the JS runner cancels on disconnect anyway

    async def _drain_turn(self) -> AsyncIterable:
        """Yield the JS agent's outputs until its end-of-turn metric arrives."""
        assert self.ws is not None
        loop = asyncio.get_running_loop()
        deadline = loop.time() + 60
        while loop.time() < deadline:
            try:
                msg = await self.ws.receive(timeout=deadline - loop.time())
            except asyncio.TimeoutError:
                return
            if msg.type != aiohttp.WSMsgType.TEXT:
                return
            data = json.loads(msg.data)
            t = data.get("type")
            if t == "message":
                yield AgentSendText(text=data.get("content", ""), interruptible=data.get("interruptible", True))
            elif t == "end_call":
                yield AgentEndCall(reason=data.get("reason") or "agent_ended", interruptible=False)
                return
            elif t == "transfer":
                yield AgentTransferCall(target_phone_number=data.get("target_phone_number", ""), interruptible=False)
                return
            elif t == "dtmf":
                yield AgentSendDtmf(button=data.get("button", ""))
            elif t == "tool_call":
                args = data.get("arguments") or {}
                call_id = data.get("id") or data.get("name", "tool")
                name = data.get("name", "tool")
                if data.get("result") is None:
                    yield AgentToolCalled(tool_call_id=call_id, tool_name=name, tool_args=args)
                else:
                    yield AgentToolReturned(tool_call_id=call_id, tool_name=name, tool_args=args, result=data.get("result"))
            elif t == "log_metric":
                yield LogMetric(name=f"js_{data.get('name', 'metric')}", value=data.get("value"))
                if data.get("name") == TURN_SENTINEL:
                    return
            elif t == "log_event":
                yield LogMessage(name=str(data.get("event", "js_log")), level="info", message=json.dumps(data.get("metadata"))[:500])
            elif t == "error":
                # Deliberate: surface JS errors as logs rather than killing the
                # call — the JS agent already spoke or will retry next turn.
                yield LogMessage(name="js_error", level="error", message=str(data.get("content"))[:500])
            # "config"/"custom" outputs are not mapped: the relay targets the
            # cartesia-js runner, which never emits them today.

    async def _cleanup(self) -> None:
        if self.ws is not None and not self.ws.closed:
            await self.ws.close()
        if self.session is not None and not self.session.closed:
            await self.session.close()


async def get_agent(env: AgentEnv, call_request: CallRequest):
    logger.info(f"[relay] call {call_request.call_id} -> forwarding to JS agent")
    agent = JsBridgeAgent(call_request)
    # Run on turn-shaped events + CallEnded (for cleanup); cancel on barge-in.
    run_filter = lambda e: isinstance(e, (CallStarted, UserTurnEnded, UserDtmfSent, CallEnded))
    cancel_filter = lambda e: isinstance(e, UserTurnStarted)
    return (agent, run_filter, cancel_filter)


app = VoiceAgentApp(get_agent=get_agent)

if __name__ == "__main__":
    print("Starting cartesia-js relay (Python shell -> Bun/TypeScript agent)")
    app.run()
