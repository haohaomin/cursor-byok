"""Join Cursor 3.34.8 Glass model selection and two real server connections on loopback."""
from contextlib import closing
from http.client import HTTPConnection
import json
from pathlib import Path
import re
import sqlite3
import subprocess
from time import monotonic
from uuid import uuid4

from cursor_loopback import CHAT, RESPONSES, LOCAL, ToolModel, frames, run_cases
from issue346_catalog import WORKBENCH

PARENT = "test-model"
SEARCH = "search"
REGULAR = "regular"
FAST = (PARENT, "xhigh", True)
LOW = (SEARCH, "low", False)
# Setting, Task role, explicit Task model, expected HTTP tuple.
CASES = {
    "configured": ("custom", "explore", None, (SEARCH, "max", False)),
    "same-id": ("same", "explore", "inherit", (PARENT, "medium", False)),
    "fast": ("fast", "explore", None, (SEARCH, "medium", True)),
    "inherit": ("inherit", "explore", None, FAST),
    "automatic": ("default", "explore", "inherit", LOW),
    "hidden": ("default", "explore", None, FAST),
    "off": ("default", "explore", None, FAST),
    "explicit": ("custom", "explore", REGULAR, (REGULAR, "high", False)),
    "ordinary": ("custom", "generalPurpose", None, FAST),
    "group": ("group", "explore", None, LOW),
}


def setup(db, mode):
    group = "alias:" + str(uuid4())
    with closing(sqlite3.connect(db.as_uri() + "?mode=rw", uri=True)) as conn, conn:
        conn.execute("UPDATE model_configs SET reasoning_effort='high', context_window_tokens=272000")
        for name, effort in [(SEARCH, "low"), (REGULAR, "high")]:
            conn.execute("""INSERT INTO model_configs
                (model_hash,display_name,model_id,model_type,base_url,api_key,tooltip_data,openai_endpoint,
                 reasoning_effort,context_window_tokens,created_at_ms,updated_at_ms)
                SELECT ?,?,?,model_type,base_url,api_key,tooltip_data,openai_endpoint,?,272000,1,1
                FROM model_configs WHERE model_hash='test-model'""", (name, name + " Fast", name, effort))
        conn.execute("""INSERT INTO model_channels
            (channel_id,name,sort_order,model_type,base_url,use_full_url,api_key,openai_endpoint,
             custom_headers_enabled,custom_headers_json,created_at_ms,updated_at_ms)
            SELECT 'local','Local',1,model_type,base_url,0,api_key,openai_endpoint,0,'{}',1,1
            FROM model_configs WHERE model_hash='test-model'""")
        conn.executemany("INSERT INTO model_channel_members VALUES (?, 'local')", [(PARENT,), (SEARCH,)])
        prices = [dict(model_hash=name, input_per_million=price, output_per_million=price,
                       cache_read_per_million=0, cache_write_per_million=0)
                  for name, price in [(PARENT, 10), (SEARCH, 2), (REGULAR, 1)]]
        conn.executemany("INSERT INTO service_settings(setting_key,value_json,updated_at_ms) VALUES (?,?,1)",
                         [("model_token_pricing", json.dumps(prices)), ("cheaper_explore", json.dumps(mode != "off"))])
        if mode == "group":
            conn.execute("""INSERT INTO model_aliases
                (alias_id,display_name,description,sort_order,enabled,sticky,return_mode,created_at_ms,updated_at_ms)
                VALUES (?,'Group','fixture',1,1,0,'new_sessions',1,1)""", (group,))
            for i, name in enumerate([SEARCH, REGULAR]):
                conn.execute("""INSERT INTO model_alias_targets
                    (target_id,alias_id,sort_order,enabled,source_type,model_hash) VALUES (?,?,?,1,'api',?)""",
                             (str(uuid4()), group, i, name))
    return group


def config(model, effort, fast):
    params = [] if not effort else [{"id": "reasoning", "value": effort}, {"id": "fast", "value": str(fast).lower()}]
    return dict(modelName=model, selectedModels=[dict(modelId=model, parameters=params)], maxMode=False)


def native(catalog, **data):
    out = subprocess.check_output(["node", Path(__file__).with_name("issue337_effort.mjs"),
                                   WORKBENCH, catalog, "handoff"], input=json.dumps(data), text=True, timeout=10)
    return json.loads(out)


def model_text(model):
    fields = ['model_id:' + json.dumps(model["modelId"]), 'max_mode:' + json.dumps(model["maxMode"])]
    for param in model["parameters"]:
        fields.append("parameters {id:%s value:%s}" % (json.dumps(param["id"]), json.dumps(param["value"])))
    return "{" + " ".join(fields) + "}"


def parent_request(selection):
    fields = ['run_request {conversation_id:"root" requested_model' + model_text(selection["parent"])]
    fields.extend("selected_subagent_models" + model_text(m) for m in selection["candidates"])
    for entry in selection["overrides"]:
        value = entry["selection"]
        body = "model" + model_text(value["value"]) if value["case"] == "model" else value["case"] + ":true"
        fields.append('subagent_model_overrides {subagent_type:"explore" ' + body + '}')
    fields.append('action {user_message_action {user_message {message_id:"u" text:"Delegate review" mode:AGENT_MODE_AGENT}}}}')
    return " ".join(fields)


def child(port, codec, catalog, frame, role, expected_id):
    args = frame.split("subagent_args {", 1)[1]

    def value(key):
        return re.search(r'\b' + key + r': "([^"]+)"', args)[1]

    params = [dict(id=k, value=v) for k, v in re.findall(r'model_parameters {\s+id: "([^"]+)"\s+value: "([^"]+)"', args)]
    assert len(params) == args.count("model_parameters {")
    assert value("parent_conversation_id") == "root" and value("subagent_type") == role
    task = dict(modelId=value("model_id"), modelParameters=params, subagentType=value("subagent_type"),
                toolCallId=value("tool_call_id"), prompt=value("prompt"))
    model = native(catalog, task=task, maxMode=False)
    assert task["modelId"] == model["modelId"] == expected_id, (task, model)
    assert model["parameters"] == params, (task, model)
    run = ('run_request {conversation_id:"child" subagent_type_name:' + json.dumps(task["subagentType"]) +
           ' requested_model' + model_text(model) + ' action {user_message_action {user_message {text:' +
           json.dumps(task["prompt"]) + ' mode:AGENT_MODE_AGENT}}}}')
    headers = {"x-parent-request-id": "parent", "x-parent-agent-tool-call-id": task["toolCallId"]}
    output = [f for f, _ in frames(port, "child", codec, run, parent_headers=headers)]
    assert sum("turn_ended {" in f for f in output) == 1
    answer, = [re.search(r'text: "([^"]+)"', f)[1] for f in output if 'text: "Done"' in f]
    return answer


def exercise(port, codec, mock, db, env):
    start = monotonic()
    mode = mock.mode.split("-", 1)[1]
    setting, role, explicit, expected = CASES[mode]
    group = setup(db, mode)
    catalog = db.with_suffix(".pb")
    with closing(HTTPConnection(LOCAL, port, timeout=8)) as conn:
        conn.request("POST", "/aiserver.v1.AiService/AvailableModels", b"",
                     {"content-type": "application/proto", "x-server-upstream-url": "http://127.0.0.1:1"})
        response = conn.getresponse()
        assert response.status == 200
        catalog.write_bytes(response.read())
    overrides = {"mode": setting}
    if setting not in ("default", "inherit"):
        options = {"custom": (SEARCH, "max", False), "same": (PARENT, "medium", False),
                   "fast": (SEARCH, "medium", True), "group": (group, None, False)}
        overrides = dict(mode="model", modelConfig=config(*options[setting]))
    parent = (PARENT, "xhigh", False) if mode == "fast" else FAST
    selection = native(catalog, parent=config(*parent), overrides={"explore": overrides},
                       hidden=[SEARCH] if mode == "hidden" else [])
    ids = {m["modelId"] for m in selection["candidates"]}
    assert {PARENT, REGULAR} <= ids and (SEARCH in ids) == (mode != "hidden")
    args = dict(description="Review", prompt="Review child", subagent_type=role, run_in_background=False)
    if explicit:
        args["model"] = explicit
    mock.task = ("task", "Task", args)
    turns = 0
    for frame, append in frames(port, "parent", codec, parent_request(selection)):
        if "exec_server_message {" in frame:
            assert len(mock.calls) == 1
            answer = child(port, codec, catalog, frame, role, group if mode == "group" else expected[0])
            assert len(mock.calls) == 2
            uid = re.search(r"\bid: (\d+)", frame)
            exec_id = re.search(r'\bexec_id: ("[^"]*")', frame)[1]
            append("exec_client_message {id:" + (uid[1] if uid else "0") +
                   " exec_id:" + exec_id + ' subagent_result {success {agent_id:"child" final_message:' +
                   json.dumps(answer) + "}}}")
        turns += int("turn_ended {" in frame)
    actual = [(r["model"], r.get("reasoning_effort") if mock.endpoint == CHAT else r.get("reasoning", {}).get("effort"),
               r.get("service_tier") == "fast") for r in mock.calls]
    print(mock.mode, actual, round(monotonic() - start, 3), "seconds", flush=True)
    assert turns == 1 and actual == [parent, expected, parent]
    assert all("service_tier" not in req for req, (_, _, fast) in zip(mock.calls, actual) if not fast)
    key = "messages" if mock.endpoint == CHAT else "input"
    before, _, after = [r[key] for r in mock.calls]
    assert before == after[:len(before)]
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
        assert conn.execute("SELECT conversation_id,status FROM runs ORDER BY conversation_id").fetchall() == [
            ("child", "completed"), ("root", "completed")]
        assert conn.execute("SELECT call_id,result_is_error FROM tool_round_calls").fetchall() == [("task", 0)]


class Mock(ToolModel):
    def do_POST(self):
        self.tools = [self.server.task, None]
        super().do_POST()

    def log_message(self, *_):
        pass


if __name__ == "__main__":
    run_cases({CHAT: ["chat-" + m for m in CASES], RESPONSES: ["responses-" + m for m in CASES]}, Mock, exercise)
