export type PlaylistSort = "playlist" | "added";
export type PlaylistTimeline = "rank" | "calendar";

export interface PlaylistConfig {
  id: string;
  name: string;
  tagline: string;
  codePrefix: string;
  sort: PlaylistSort;
  timeline: PlaylistTimeline;
}

export const playlists = {
  recap: {
    id: "PLa0HbHvO_-fo",
    name: "2026 Recap",
    tagline: "2026 RECAP",
    codePrefix: "R26",
    sort: "playlist",        // keep YouTube's order: it is the ranking
    timeline: "rank",        // "rank" | "calendar"
  },
  songs2026: {               // keep, dormant, so I can switch back with one line
    id: "PLIPM7LT7vHXE",
    name: "songs of 2026",
    tagline: "SONGS OF 2026",
    codePrefix: "S26",
    sort: "added",
    timeline: "calendar",
  },
} as const satisfies Record<string, PlaylistConfig>;

export type PlaylistKey = keyof typeof playlists;

export interface RankTier {
  label: "TOP 10" | "TOP 25" | "TOP 50" | "TOP 100" | "DEEP CUTS";
  color: string;
}

export function getRankTier(rank: number): RankTier {
  if (rank <= 10) return { label: "TOP 10", color: "#E5484D" };
  if (rank <= 25) return { label: "TOP 25", color: "#D48C24" };
  if (rank <= 50) return { label: "TOP 50", color: "#2B7A78" };
  if (rank <= 100) return { label: "TOP 100", color: "#3B6FD4" };
  return { label: "DEEP CUTS", color: "#8E44AD" };
}

export const config = {
  brand: "IwasHere",
  playlists,
  activePlaylist: "songs2026" as PlaylistKey,
  get playlist(): PlaylistConfig {
    return this.playlists[this.activePlaylist];
  },
  get playlistId(): string {
    return this.playlists[this.activePlaylist].id;
  },
  get playlistName(): string {
    return this.playlists[this.activePlaylist].name;
  },
  get tagline(): string {
    return this.playlists[this.activePlaylist].tagline;
  },
  get codePrefix(): string {
    return this.playlists[this.activePlaylist].codePrefix;
  },
  get sort(): PlaylistSort {
    return this.playlists[this.activePlaylist].sort;
  },
  get timeline(): PlaylistTimeline {
    return this.playlists[this.activePlaylist].timeline;
  },
  hidePlayer: false,
  coverOverlayText: false,
  socialLinks: {
    instagram: "https://instagram.com",
    bandcamp: "https://bandcamp.com",
  },
};
