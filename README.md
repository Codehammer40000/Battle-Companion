# Battle Companion 2.0 • local beta

A two-player tabletop companion for one screen. Download **play.html** from the development branch and open it in a desktop browser. The file contains the board and scripts. Keep the same file location and browser for local saves.

## Start a match

1. Load each player's New Recruit JSON. Check the totals, attached leaders and any limit warning. Reimport older rosters to get updated per-unit costs.
2. Select **Layout**. Choose a built-in board or import a saved Rapid Ingress page with its terrain-data file. The blank board has no objectives.
3. Open **Mission**. Add primary rules and enter one secondary card per line per side. Choose fixed or shuffled tactical. Draw and discard manually. Close with **Done** to commit. Both hands are visible. The official mission deck is not included.
4. Choose first player, begin and deploy. Staged models start outside the board. Drag one model, right-drag its group or switch the drag mode. Select a rectangular vehicle and click **Est. hull** to enter measured inches. Dimensions apply to the current placement.
5. Use **Rules** for reminders, **OC** for terrain objective totals, **Synapse** for source ranges and **Focus** to hide panels. Use the score controls after checking mission timing. Ready adds 10 separately from primary.
6. Select a shooter, profile and target. Review possible firers, range and line of sight before rolling. Confirm an exception only when appropriate. The mission log records overrides and resource changes. Use open dice for manual rulings.

## Recovery

Use **Save** and periodically export from **Table**, especially before switching computers. Snapshots carry the selected custom board, score history, active dice and deck order. Room labels are for manual file exchange. There is no live networking. Avoid simultaneous edits in multiple tabs. Undo covers recent tracked actions in memory, including moves, scoring, mission edits and phase changes. It is not a replay of every die or UI click.

## Rules coverage

This is a play aid. Check these cases at the table.

- Movement warnings cover individual drag distance and end-of-phase horizontal coherency. Players resolve path length across drags, overlap, elevation, deployment restrictions and special moves.
- Range and sight are 2D estimates. Verify actual weapon bearers, intervening models, Hidden, cover, engagement, terrain height and any exceptions. Range circles are guides for non-round bases.
- The damage helper uses smaller wound pools first for mixed units. Resolve different save profiles, allocation choices and unusual effects manually. Synapse checks use deployed sources on the map.
- OC uses base stats and tracked shock. Confirm secured control, modifiers, pack limits and card timing. The stratagem tracker scopes ordinary use to a phase. Check target restrictions and special use limits manually.

## Develop

Source lives in app/js and app/css. The src tree is legacy. The Windows build runs build.bat. GitHub Pages builds from main with scripts/build.ps1. The portable preview and tests require Node 20+ and no npm packages.

```sh
node scripts/test-table.mjs
node scripts/build-offline.mjs
```

The portable build creates dist/index.html and app/play.html. Copy dist/index.html to both root HTML files for a repository preview. Test the served bundle as well as the modules.

Fan project. Warhammer 40,000 © Games Workshop Ltd.
