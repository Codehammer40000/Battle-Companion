# Battle Companion 2.5 • tabletop beta

A two-player tabletop companion for local and linked screens. Download **play.html** from the development branch and open it in a desktop browser. The file contains the board and scripts. Keep the same file location and browser for local saves.

## Start a match

1. Load each player's New Recruit JSON. Check the totals, attached leaders and any limit warning. Reimport older rosters to get updated per-unit costs.
2. Open **Mission & terrain** and select both primaries. Pick one of the three previews for the pairing. Each of the 45 boards uses image-derived terrain on a 44 × 60 inch grid. Verify tight calls against the original diagrams. Legacy boards and archival diagrams remain available through the battlefield list. Choose a built-in board or import a saved Rapid Ingress page with its terrain-data file. The blank board has no objectives.
3. Open **Mission**. Add primary rules and enter one secondary card per line per side. Choose fixed or shuffled tactical. Draw and discard manually. Close with **Done** to commit. Both hands are visible. Export a reusable pack to share the same setup. The official mission deck is not included.
4. Choose first player, begin and deploy. Staged models start outside the board. Drag one model, right-drag its group or switch the drag mode. Select a rectangular vehicle and click **Est. hull** to enter measured inches. Dimensions apply to the current placement.
5. Use **Rules** for reminders, **OC** for terrain objective totals, **Synapse** for source ranges and **Focus** to hide panels. Use the score controls after checking mission timing. Ready adds 10 separately from primary.
6. Select a shooter, profile and target. Review possible firers, range and line of sight before rolling. Confirm an exception only when appropriate. The mission log records overrides and resource changes. Use open dice for manual rulings.

## Combat

- In Shooting or Fight, select the attacking group and a target. Pick a weapon on the datasheet or open the roller to compare profiles. Attached leaders have their own entries. Check eligible models, equipped copies and modifiers before rolling.
- In Charge, select targets before rolling. Move the models and confirm the charge. Cancelling after rolling restores positions and spends the attempt.
- Minimize the tray to inspect the board. Select matching dice by value or select failures to reroll. Apply damage before leaving the attack. Use the free roller for exceptions.
- For matches started on older versions, import the original JSON in a new match to refresh weapon quantities. Existing saves retain imported data.

## Out-of-phase actions

Use **React** before leaving the current phase. The opponent is selected by default. Select a rule and reacting unit, then activate. The battle guide stays on the original phase. **Cancel reaction** restores CP before any roll. After rolling, close the tray or apply the result and choose **End reaction**.

- At the end of enemy Movement, **Fire Overwatch** costs 1 CP. Pick one visible, unengaged enemy within 24″ on the map. Resolve each eligible weapon against that unit. Hit rolls need natural sixes and cannot be rerolled. Torrent skips the hit roll. Do not start another action with that unit this phase.
- At the end of enemy Charge, **Leap to Defend** costs 1 CP and uses completed charge moves recorded this phase. **Into the Fray** costs 2 CP and caps the modified distance at 6″. Select reachable targets, move, then finish the charge.
- For another ability, choose **Other rule** and the permitted action. Apply its cost and special conditions manually. Players confirm timing, discounts and conflicts with other stratagems on the same unit. Only one reaction can be active at once.

## Recovery

Use **Save** and periodically export from **Table**, especially before switching computers. Snapshots carry the selected custom board, score history, active dice and deck order. Room labels are for manual file exchange. Use Link for live handoff. Avoid simultaneous edits in unrelated tabs. Undo covers recent tracked actions in memory, including moves, scoring, mission edits and phase changes. It is not a replay of every die or UI click.

## Rules coverage

This is a play aid. Check these cases at the table.

- Movement warnings cover cumulative straight-line drag segments and end-of-phase horizontal coherency. Players resolve curved paths, overlap, elevation, deployment restrictions and special moves.
- Range and sight are 2D estimates. Verify actual weapon bearers, intervening models, Hidden, cover, engagement, terrain height and any exceptions. Range circles are guides for non-round bases.
- The damage helper uses smaller wound pools first for mixed units. Attached units resolve ordered saves and per-group damage prevention. Check allocation choices, mixed saves inside one datasheet and unusual effects manually. Synapse checks use deployed sources on the map.
- OC uses base stats and tracked shock. Confirm secured control, modifiers, pack limits and card timing. The stratagem tracker scopes ordinary use to a phase. Check target restrictions and special use limits manually.

## Develop

Source lives in app/js and app/css. The src tree is legacy. The Windows build runs build.bat. GitHub Pages builds from main with scripts/build.ps1. The portable preview and tests require Node 20+ and no npm packages.

```sh
node scripts/test-table.mjs
node scripts/build-offline.mjs
```

The portable build creates dist/index.html and app/play.html. Copy dist/index.html to both root HTML files for a repository preview. Test the served bundle as well as the modules.

Fan project. Warhammer 40,000 © Games Workshop Ltd.

## 2.1 tools

**Edit board** opens a draft of the current orientation. Pick an area, then add a linked wall. Drag corners or use inch measurements. Save a copy to leave the original intact. Board JSON is independent of mission pack JSON. Editing the board keeps model coordinates fixed, so finish layout changes before deploying.

**Mission** supports primary and secondary awards, tactical discards, reshuffling, secured-objective notes and formation notes. Apply decisions with Done. The mission pack is a reusable starting configuration. Use a table snapshot to preserve a specific hand and draw order. Players remain responsible for timing, secured status and score caps.

**Fight** has a step selector and a switch for the acting player. Use these to alternate activations. Changing the acting player clears the combat tray. Complete the current roll before switching. Pass control separately if playing across screens. Use the discount button only for a qualifying CP reduction.

## Linked play

- Choose Link and Open second window for two displays on one computer. Only the original window saves. Closing either window ends the shared session.
- Experimental direct WebRTC mode uses private invitation and reply text. Host creates the invitation, guest pastes it and creates the reply, then host pastes that reply and connects. Share text only with trusted players. The exchange may include network addresses. Each player sees the entire table, including both decks. Joining replaces the guest table and autosave. Export first.
- The active player controls both armies until Pass control. Rolls and moves sync, cameras stay local. Undo history is local and clears on receiving a shared state. Use Table → Connection settings to disconnect. Compare snapshots after a link failure.
- Connectivity depends on browser and network support. No relay or public matchmaking server is bundled. Optionally configure your own STUN endpoint. If no route is available, use snapshot exchange. Remote networking requires field testing.

### External mission references
In Mission, choose each player's primary to resolve both GDM links. Add secondary titles individually or paste your own list, one title per line. The GDM index links to Defender pages. Confirm the applicable version externally. Fixed eligibility warnings cover recognized names only. Custom choices remain possible. Packs retain both primary choices and work with earlier v1 packs. Links require internet access. No card text or images are bundled and scoring remains manual.

### Terrain library and visibility
Mission links both selections to the matching GDM layout page. Local matches include reversed pairings. Check deployment orientation before placing models. Rapid Ingress A/B/C labels are source identifiers and do not imply equivalence to current GDM numbering.

The 12 archived diagram boards use the repository's high-resolution pages, cropped to a 44 × 60 inch portrait table. The deployment shading and walls are part of the image. Objective polygons are hand estimates. Check close calls on the diagram. The image requires the scripts/layout-previews directory alongside the hosted HTML. Edit board supports tracing terrain over the image. Remove diagram only after adding the areas and physical features needed for automated visibility. Keeping the diagram enables manual sight checks.

On the seven Rapid Ingress boards, each feature's mean vertex position was checked against all footprints. Unique containment corrected 34 assignments. This checks linkage, not an exact survey of wall edges. Obscuring areas exclude the two models' occupied areas. Ground-level dense walls are tested independently via segment intersections. The preview and shooting roller search both model perimeters independently, including rotated hull corners. Blocked paths are refined down to 0.25 mm perimeter intervals with a 1 mm wide sight line. The LoS label measures the displayed ray. Weapon range uses the nearest base or hull gap. Light features are treated as see-through. Players judge actual height, openings, partial cover, hidden status and special cases.

## 2.2 playtest
Drop a New Recruit JSON on each player slot or click to browse. Preview board leaves setup temporarily. Use Return to setup to continue. Search the army drawer by unit name or filter for deployment, remaining actions, board presence or casualties. The filter is local to that view.

Use Dice for a free pool. Choose D3 or D6 and a count from 1 to 200. The quick count buttons roll immediately. Changing the current target number rechecks existing results. Tap dice or use selection shortcuts before rerolling or removing them. Advance, charge and leadership trays use fixed counts. Escape closes the tray. Free rolls and manual rerolls rely on player agreement.
