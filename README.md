# IwasHere — SONGS OF 2026 (3D Disc Archive)

A single-page 3D vinyl record-shelf archive powered by a live YouTube Music playlist (`PLIPM7LT7vHXE`). Each song in the playlist is rendered as a physical 3D record box on a curved cylindrical shelf; selecting one pulls out a grooved vinyl disc, drops it onto a brushed-aluminium turntable platter, zooms in, and wipes into a dynamically tinted detail page with a docked YouTube IFrame mini-player.

## Stack
- **Frontend**: Vite + React 18 + TypeScript
- **3D Stage**: Three.js (`0.170.0`), `@react-three/fiber`, `@react-three/drei`
- **Motion**: GSAP (`gsap`)
- **Serverless API**: `/api/playlist` (YouTube Data API v3 `playlistItems.list` + `videos.list` with 10-minute cache) and `/api/cover` (CORS-safe thumbnail proxy for 16:9 black letterbox cropping & dominant color extraction)

## Configuration & Overrides
- **[src/config.ts](./src/config.ts)**: Configure `brand` (`"IwasHere"`), `tagline` (`"SONGS OF 2026"`), `codePrefix` (`"S26"`), `playlistId` (`"PLIPM7LT7vHXE"`), `sort` (`"added"`), and optional footer social links.
- **[src/data/overrides.json](./src/data/overrides.json)**: Keyed by YouTube `videoId` to supply custom `genre`, `blurb`, `caption` (the two-line italic serif caption on the detail page), or a manual `coverUrl`.

## Environment Variables (`.env.local`)
Create `.env.local` in the project root (or configure in Vercel Project Settings -> Environment Variables):
```env
YT_API_KEY=your_youtube_data_api_v3_key
YT_PLAYLIST_ID=PLIPM7LT7vHXE
```
The API key is read exclusively by `/api/playlist` on the server and is never exposed to the client bundle.

## Local Development
```bash
npm install
npm run dev
```
Open `http://localhost:5173`. Both `/api/playlist` and `/api/cover` are mounted automatically by the custom Vite middleware in `vite.config.ts`.

## Deployment (Vercel)
1. Push the `IwasHere` directory to GitHub or run `npx vercel` inside `IwasHere`.
2. Add `YT_API_KEY` and `YT_PLAYLIST_ID` in the Vercel dashboard under **Settings → Environment Variables**.
3. Deploy — `vercel.json` routes `/api/*` to the serverless handlers and all other paths to the Vite SPA.
