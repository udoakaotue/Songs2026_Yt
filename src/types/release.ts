export type TrackItem = {
  n: number;
  title: string;
  durationSec: number;
  id?: string;
};

export type Release = {
  id: string;          // videoId
  rank: number;        // 1-based position in the active playlist ranking/order
  total: number;       // total number of playable items in the playlist
  code: string;        // `${codePrefix}-${rank padded to 3}` e.g. "R26-007"
  title: string;       // cleaned: strip "(Official Video)", "[Lyrics]", "- Topic", feat. noise
  artist: string;      // channel title minus " - Topic", or the part before " - " in the title
  addedAt: string;     // ISO date added to the playlist
  addedLabel: string;  // "14 MAR"
  month: number;       // 0-11
  genre: string;       // from overrides.json, else "" (UI falls back to the month name or tier)
  durationSec: number;
  embeddable: boolean;
  coverUrl: string;    // best thumbnail (maxres > standard > high)
  spineColor: string;  // dominant color, computed on the client and cached in localStorage
  labelColor: string;  // a contrasting accent for the vinyl label
  blurb: string;       // overrides.json, else first 2 non-empty description lines (max 140 chars), else playlist-appropriate fallback
  caption?: string;    // optional override or generated caption for detail page
  tracks: { n: number; title: string; durationSec: number }[]; // selected song first, then the next 4 on the shelf (wrapping)
};

export type ReleaseOverride = {
  genre?: string;
  blurb?: string;
  caption?: string;
  coverUrl?: string;
};
