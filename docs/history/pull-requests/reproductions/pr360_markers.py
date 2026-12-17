"""Check the delimiter rules of leookun/cursor-byok #360 with in-memory text only."""


def marker(direction, host):
    return f"# {direction} cursor-byok molten-ssh: {host} {direction}"


def simulate(text):
    keep = []
    inside = removed = False
    for line in text.splitlines():
        if inside:
            if line.strip() == marker("<<<", "alpha"):
                inside = False
        elif line.strip() == marker(">>>", "alpha"):
            inside = removed = True
        else:
            keep.append(line)
    if not removed:
        return text
    return "".join(line + "\n" for line in keep).lstrip("\n")


def run():
    other = "Host beta\n    User other\n"
    start = marker(">>>", "alpha") + "\nHost alpha\n"
    end = marker("<<<", "alpha") + "\n"
    wrong = marker("<<<", "gamma") + "\n"
    for case, text, expected in (
        ("complete", start + end + other, other),
        ("missing end", start + other, ""),
        ("different end", start + wrong + other, ""),
        ("different host", other, other),
        ("unrelated prefix", other + start, other),
    ):
        result = simulate(text)
        print(case, "beta kept", other in result)
        assert result == expected


if __name__ == "__main__":
    run()
