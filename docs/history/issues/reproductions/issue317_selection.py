"""Create a provider channel via the desktop API and use the ID returned to Cursor."""
from contextlib import closing
from http.client import HTTPConnection
import json
import subprocess

from cursor_loopback import CHAT, RESPONSES, LOCAL, frames, run_cases
from issue244_notifications import Mock, values
from pr493_run import direct_frames


class Catalog(Mock):
    def do_GET(self):
        assert self.path == "/v1/models", self.path
        body = json.dumps({"data": [{"id": "deepseek-chat"}]}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def exercise(port, codec, mock, db, env):
    def admin(path, method="GET", data=None):
        with closing(HTTPConnection(LOCAL, port, timeout=8)) as client:
            client.request(method, "/__byok-api__/api/" + path, None if data is None else json.dumps(data),
                           {"Content-Type": "application/json"})
            response = client.getresponse()
            body = response.read()
            assert 200 <= response.status < 300, (path, response.status, body[:180])
            return json.loads(body) if body else None

    def rpc(path):
        with closing(HTTPConnection(LOCAL, port, timeout=8)) as client:
            client.request("POST", "/" + path, b"", {"Content-Type": "application/proto",
                           "X-Server-Upstream-Url": "http://127.0.0.1:1"})
            response = client.getresponse()
            body = response.read()
            assert b"key-for-317" not in body
            return response.status, body

    def catalog():
        status, models = rpc("aiserver.v1.AiService/AvailableModels")
        code, usable = rpc("agent.v1.AgentService/GetUsableModels")
        assert (code, usable) == rpc("aiserver.v1.AiService/GetUsableModels")
        assert status == code == 200
        details = subprocess.check_output([*codec, "--decode=agent.v1.GetUsableModelsResponse"],
                                          input=usable).decode()
        hashes = values(details, "model_id")
        assert all(uid in models for uid in hashes)
        return hashes

    config = dict(type="openai", base_url=f"http://{LOCAL}:{mock.server_port}/v1",
                  api_key="key-for-317", openai_endpoint=mock.endpoint)
    channel = admin("channels", "POST", dict(config, name="DeepSeek fixture"))
    path = "channels/" + channel["id"]
    assert admin("channels")["selection"] == {"mode": "all"}
    assert catalog() == [b"test-model"]
    assert admin(path + "/discover", "POST")["models"] == ["deepseek-chat"]
    assert catalog() == [b"test-model"] and not mock.calls
    model, = admin(path + "/models", "POST", {"models": [
        dict(config, model_id="deepseek-chat", display_name="DeepSeek Demo", tooltip_data="demo")]})
    uid = model["model_hash"].encode()
    published = catalog()
    assert len(published) == 2 and set(published) == {b"test-model", uid}
    admin("channels/selection", "PUT", {"mode": "none"})
    for rpc_name in ("aiserver.v1.AiService/AvailableModels", "agent.v1.AgentService/GetUsableModels",
                     "aiserver.v1.AiService/GetUsableModels"):
        status, body = rpc(rpc_name)
        assert status == 200 and uid not in body and b"test-model" not in body
    admin("channels/selection", "PUT", {"mode": "channel", "channel_id": channel["id"]})
    mock.restart()
    selected, = catalog()
    assert uid == selected and uid != b"deepseek-chat"
    for index, (transport, field) in enumerate([(frames, "requested_model"), (direct_frames, "model_details")]):
        request = ('run_request {conversation_id:"catalog-' + str(index) + '" ' + field + ' {model_id:"' +
                   selected.decode() + '"} action {user_message_action {user_message {text:"Hello" '
                   'message_id:"user" mode:AGENT_MODE_AGENT}}}}')
        answer = []
        for frame, _ in transport(port, "test-" + str(index), codec, request):
            if "text_delta {" in frame:
                answer.extend(values(frame, "text"))
        assert b"".join(answer) == f"Reply {index + 1}".encode(), answer
    assert [c["model"] for c in mock.calls] == ["deepseek-chat", "deepseek-chat"]
    print(mock.mode, "discovery only, published, hidden, selected after restart, two replies", flush=True)


if __name__ == "__main__":
    run_cases({CHAT: ["chat"], RESPONSES: ["responses"]}, Catalog, exercise)
