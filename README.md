# Windy Route — Sailing Path Planner in a Vector Field

An interactive web-based demo illustrating **minimum-time shortest path planning for a sailing ship** navigating through a 2D wind vector field with island obstacles.

Unlike Euclidean shortest-path planning, a sailing vessel moves through an **anisotropic cost field** where travel speed depends on the angle between the ship's heading and the local wind (the **True Wind Angle**, TWA), cannot sail directly into the wind (the **No-Go Zone**), and incurs a maneuvering penalty when switching tacks (**tacking** or **gybing**).

## Features

- **Configurable Sailing Polar Model**:
  - Real-time **Polar Velocity Diagram** preview showing boat speed vs. True Wind Angle and the red No-Go Zone.
  - Ship class presets: *Cruising Sloop*, *Ocean Racing Yacht*, *Foiling Catamaran*, and *Square-Rigged Tall Ship*.
  - Interactive sliders for **Max Hull Speed**, **No-Go Zone Angle**, **Upwind / Reach / Dead Run Efficiency**, **Tack/Gybe Time Penalty**, and **Optimal Wind Speed**.
- **Anisotropic Sailing Pathfinder (`src/pathfinder.js`)**:
  - **32-direction coprime angular stencil** (~11.25° average angular spacing) to avoid 45° grid staircasing and trace realistic tacking & reaching courses.
  - **Tack-augmented state space `(cell, tack)`** (Port vs. Starboard tack) with configurable maneuver penalties so the solver produces clean, macroscopic tacks instead of rapid grid chatter.
  - **Travel-Time Isochrones** rendered across the ocean showing equal-time reachable frontiers from Start.
  - Live comparison against the **Shortest Geometric Obstacle-Avoiding Path**.
- **Procedural Sea & Wind Generator**:
  - Click **Randomize Sea & Wind** to generate a new synoptic wind vector field (prevailing trade wind + rotational cyclones/anticyclones + smooth turbulence) and an organic island archipelago with bathymetry and topographic contours.
  - Adjust **Island Density** and **Wind Turbulence** live.
- **Interactive Visualization & Simulation**:
  - Drag the **START** and **END** beacons directly on the sea, or switch to **Set Start** / **Set End** click-to-place modes.
  - Animated wind streamlines, vector field arrows, cursor Wind & ETA inspector, and an animated sailboat with a wind-trimmed mainsail that sails the computed optimal route.

## Running Locally

Because the app uses native ES modules with zero build dependencies, serve the folder with any static HTTP server:

```powershell
py -m http.server 8000
```

Then open `http://localhost:8000` in your browser.

## Project Structure

- `index.html` — Application layout, HUD telemetry cards, and ship parameter sidebar
- `styles.css` — Maritime dark-chart styling and responsive layout
- `src/polar.js` — Sailing polar velocity model, ship presets, and polar diagram renderer
- `src/windField.js` — Procedural 2D wind vector field (trade winds + vortices + fBM noise)
- `src/islands.js` — Procedural island elevation heightfield and water collision queries
- `src/pathfinder.js` — 32-direction tack-aware A* / Dijkstra sailing solver & geometric baseline
- `src/renderer.js` — Multi-layer HTML5 Canvas renderer (bathymetry, isochrones, streamlines, arrows, route, sailboat)
- `src/main.js` — UI bindings, drag/place interaction, and route playback loop
