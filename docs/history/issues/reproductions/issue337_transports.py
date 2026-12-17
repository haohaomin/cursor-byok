"""Check queued inputs across direct Run and BidiAppend/RunSSE on opposite sides of a restart."""
from cursor_loopback import CHAT, RESPONSES, frames, run_cases
from issue337_replay import Model, exercise
from pr493_run import direct_frames


def mixed(port, codec, mock, db, env):
    route = mock.mode.split("-")[0]

    def transport(port, phase, codec, request):
        if (phase == "before") == ("directFirst" in route):
            return direct_frames(port, phase, codec, request)
        return frames(port, phase, codec, request)

    exercise(port, codec, mock, db, env, transport=transport)


if __name__ == "__main__":
    modes = [order + "-" + case for order in ("directFirst", "splitFirst")
             for case in ("inject-user-omitted", "user-inject-explicit",
                          "user-ended-omitted", "inject-fresh-explicit")]
    run_cases({CHAT: ["chat" + m for m in modes], RESPONSES: ["responses" + m for m in modes]},
              Model, mixed)
