# StarClip station projection spike — offline fixture

This is not a deployment or the owner's live fleet. It exercises actual upstream open-source station geometry, bake, compositor, body locomotion, camera and canvas hit-testing with a separate original visual asset adapter. It is separate from the StarClip task engine.

## Source and license boundary

Pinned source: androoAGI/starnet commit 100e68a10801dc7a373ef09869462e92e1a0f291. See UPSTREAM-LICENSE.txt (MIT code license). The upstream NOTICE excludes the project's name, artwork, sprites and brand identity from that license. No upstream image, sprite-sheet, font, original artwork, brand asset, backdrop artwork or prop sprite recipe file is bundled here. Original neutral crew, console/furniture/plant artwork and starfield are drawn by adapter.js.

The original upstream reusable procedural geometry/deck/hull/light/render code is vendored and invokes its own procedural structural painters; they remain upstream code. It is NOT a reproduction of the proprietary isometric illustration or sprite artwork. Geometry is original (four rect rooms and explicit narrow corridors). The upstream code copyright is retained. Name/branding in source comments identifies code provenance only, not endorsement. Do not bundle proprietary art or distribute a product under StarNet's name.

## Actual upstream modules

Exact files: vendor/util.js (extracted from pinned frontend/js/util.js); vendor/{roomfinish,worldmodel,worldsurface,stationbake-deck,stationbake-wallcraft,stationbake-hull,stationbake,worldlight,worldrenderer,piecefacing,deskseats,seatviews,propanchor,waitanchor}.js (pinned frontend/app names).
Modified vendor/world.js: retained camera/input/animation/pathing/selection code; removed init's upstream bridge/polling and routing publication; substitute original neutral sprite provider for the fallback painter. Do not authorize upstream sidecar API paths.

No imported assets. Dependencies are plain classic browser scripts; order in index.html is the tested order. adapter.js deliberately supplies neutral PropSprites/SPRITES/SpaceBG and denies global fetch and EventSource. CSP connect-src none provides a second boundary. boot.js constructs only synthetic fixture records.

## Production integration constraints

- Load the authenticated StarClip read-only fleet projection from /api/fleet via a captured native fetch that permits exact local route(s) only. Do not remove global transport guard for upstream vendor code; never initialize upstream sidecar, SSE, routing, consent, credential or tool execution modules.
- The saved StarClip layout and task engine remain authoritative. Project the currently selected deck (12 seats) into the upstream World's four rooms/props; never persist arbitrary vendor station docs into engine state. Use the fixed room geometry and explicit corridors here, but assign desks and stable agent ids from saved seats. Unseated agents remain in separate unassigned list.
- Spawn one hero via World.spawn and other visible crew via World.spawnAgent; on roster/deck change rebuild visual scene, do not spawn repeatedly every poll. Use registerAgent and original appearance colors. Use World.setActivityFor(id,'task'|'idle') only when the true status changes (running vs not running). Idle animation is decorative and never a claim of actual work. No synthetic work/run events. On stale snapshot, show feed disconnected and do not assert fresh work.
- World.setOnClick returns the real body id; resolve against authoritative snapshot and show owner-approved details or open the existing Dashboard, not a new execution lane. Room labels/placement remain organizational only.
- Real wheel-to-zoom, drag-to-pan and canvas hit-testing already run through upstream world.js. Full upstream REFIT and sidecar-dependent mechanical prop/equipment routing are not enabled. Mobile touch, full-screen/actual device performance and 250-agent fleet across paged decks still require production integration checks.

## Browser test

Run from this directory: `node spike-test.cjs` (Playwright must be present; optionally supply CHROME_BIN).

Observed: five actual fixture body IDs, compositor generation II, physical mouse wheel increased scale 1.9479 to 3.6573, actual pointer drag changed camera centre (288,210.76) to (259.29,198.46), real canvas pointer hit selected fixture-copy. No page errors, attempted sidecar transports or external requests. Screenshot: spike.png. No inference, provider calls, external data, production mutation or live user records.
