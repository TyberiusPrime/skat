# Skat

Skat against two computer players in the browser: French cards, tournament rules (Internationale
Skatordnung, Seeger-Fabian scoring, series of 36 deals). Made for tablet and PC, installable, works
offline after the first visit. No account, no server; everything stays on the device. The interface is German.

- three levels of strength
- **Tipp**: best move in every phase, with estimated chances of winning the trick and the game
- **Rückblick**: replay of a finished deal with all hands open
- statistics by level and game, score curve, CSV export
- the game is saved after every card; an error log can be exported from *Hilfe*

## Development

Needs Node 22.18 or newer.

```
npm install
npm run dev                                   # local server
npm test
npm run build                                 # result in dist/
npm run selfplay -- 30 schwer mittel leicht   # computers against each other
```

| Path | Content |
| --- | --- |
| `src/engine/` | cards, rules, scoring; `viewFor` is all a player may know |
| `src/ai/net.ts`, `src/ai/kernel/` | network evaluation (WebAssembly SIMD, JavaScript fallback) |
| `src/ai/features.ts` | input encoding of SkatZero |
| `src/ai/skatzero.ts` | bidding, discarding, card play, levels |
| `src/main.ts`, `src/ui/` | table, dialogs, cards, statistics |
| `tools/` | convert the networks, create the reference data for the tests, crop the court cards |

## Pictures

The court cards and the card back in `public/faces/` were made with an image generator (Nano Banana) and cropped with
`tools/faces.py`. Everything else on the cards is drawn in `src/ui/cards.ts`.

## Publishing

`.github/workflows/pages.yml` tests every push and publishes the default branch to GitHub Pages.
Needed once: *Settings → Pages → Source: GitHub Actions*.

## Computer players

The networks are from [SkatZero](https://github.com/Jimboom7/SkatZero) (MIT, see
`public/models/LICENSE`), compressed to 8 bits per weight. `tests/net.test.ts` compares inputs and
results with the original. The weaker levels use the same networks but pick a slightly worse move now and then.
