"""Record reference states and network outputs from the original SkatZero code.

usage: python tools/make_fixtures.py <skatzero checkout> <output.json> [deals per game type]
needs: numpy, onnxruntime
"""
import json
import sys
from pathlib import Path

import numpy as np
import onnxruntime

root = Path(sys.argv[1]).resolve()
sys.path.insert(0, str(root))
from skatzero.env.skat import SkatEnv  # noqa: E402


def load(name):
    return onnxruntime.InferenceSession(str(root / f"models/onnx/{name}.onnx"), providers=["CPUExecutionProvider"])


def evaluate(session, state):
    actions = np.array(list(state["legal_actions"].values()), dtype=np.float32)
    n = len(actions)
    obs = np.repeat(state["obs"][None].astype(np.float32), n, axis=0)
    history = np.repeat(state["history"][None].astype(np.float32), n, axis=0)
    return session.run(None, {"obs": obs, "history": history, "actions": actions})[0]


def record(game, state, values):
    raw = state["raw_obs"]
    keep = ["self", "current_hand", "others_hand", "trace", "points", "bids", "bid_jacks",
            "blind_hand", "open_hand", "soloplayer_open_cards", "drueck", "pos", "actions"]
    entry = {k: raw[k] for k in keep}
    entry["game"] = game
    entry["skat"] = raw["skat"] if raw["self"] == 0 and not raw["blind_hand"] else []
    entry["obs"] = np.flatnonzero(state["obs"]).tolist()
    entry["history"] = np.flatnonzero(state["history"]).tolist()
    entry["values"] = [round(float(v), 4) for v in values]
    # deep copy: the environment keeps mutating its lists
    return json.loads(json.dumps(entry, default=int))


def play_deal(env, game, sessions, entries):
    state, player = env.reset()
    pending_discard = not env.game.round.blind_hand
    if pending_discard:
        env.game.state = env.game.get_state(0)
        state, player = env.extract_state(env.game.state), 0
    while not env.is_over():
        values = evaluate(sessions[player], state)
        entries.append(record(game, state, values))
        action = list(state["legal_actions"])[int(np.argmax(values))]
        if pending_discard:
            state = env.extract_state(env.game.druecken(env.decode_action(action)))
            player = env.game.round.current_player
            pending_discard = False
        else:
            state, player = env.step(action)


def main():
    deals = int(sys.argv[3]) if len(sys.argv) > 3 else 3
    entries = []
    for game in "DGN":
        sessions = [load(f"{game}_{i}") for i in range(3)]
        env = SkatEnv(seed=7, gametype=game)
        for _ in range(deals):
            play_deal(env, game, sessions, entries)
    Path(sys.argv[2]).write_text(json.dumps(entries, separators=(",", ":")) + "\n")
    print(len(entries), "states")


if __name__ == "__main__":
    main()
