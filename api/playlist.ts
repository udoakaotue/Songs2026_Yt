import fs from "node:fs";
import path from "node:path";
import { config, getRankTier } from "./_config.js";
import overrides from "./_overrides.js";
import type { Release, ReleaseOverride } from "../src/types/release.js";

const MONTHS_SHORT = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
const MONTHS_FULL = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December"
];

const DEFAULT_SPINE_PALETTE = [
  "#1D2D44", "#F0EBD8", "#E06D3B", "#98C1D9", "#B8332A",
  "#F2B89A", "#234E94", "#6B1D2F", "#A3D9C9", "#181818",
  "#E899B5", "#2B7A78", "#D4A024", "#3D2652"
];

const DEFAULT_LABEL_PALETTE = [
  "#E5484D", "#2B7A78", "#F0EBD8", "#1D2D44", "#F4C95D",
  "#1D2D44", "#F2B89A", "#F0EBD8", "#1D2D44", "#E5484D",
  "#181818", "#A3D9C9", "#181818", "#F2B89A"
];

const CACHE_VERSION = 3;
const CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes

interface CachedPlaylistEntry {
  cacheVersion: number;
  cacheKey: string;
  timestamp: number;
  playlistId: string;
  sort: string;
  codePrefix: string;
  timeline: string;
  releases: Release[];
}

const memoryCache = new Map<string, CachedPlaylistEntry>();

function getDiskCachePath(playlistId: string, sort: string, codePrefix: string, timeline: string): string {
  const safeId = playlistId.replace(/[^a-zA-Z0-9_-]/g, "_");
  return path.resolve(
    process.cwd(),
    `node_modules/.cache/iwashere_playlist_cache_v${CACHE_VERSION}_${safeId}_${sort}_${codePrefix}_${timeline}.json`
  );
}

class PlaylistApiError extends Error {
  httpStatus: number;
  playlistId: string;

  constructor(message: string, httpStatus: number, playlistId: string) {
    super(message);
    this.name = "PlaylistApiError";
    this.httpStatus = httpStatus;
    this.playlistId = playlistId;
  }
}

async function fetchWithRetry(url: string, retries = 3): Promise<Response> {
  let lastErr: any;
  for (let attempt = 0; attempt < retries; attempt++) {
    try {
      const res = await fetch(url);
      return res;
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
    }
  }
  throw lastErr;
}

function applyOverridesToReleases(
  releases: Release[],
  overrides: Record<string, ReleaseOverride>
): Release[] {
  return releases.map((r) => {
    const ovr = overrides[r.id];
    if (!ovr) return r;
    return {
      ...r,
      genre: ovr.genre ?? r.genre,
      blurb: ovr.blurb ?? r.blurb,
      coverUrl: ovr.coverUrl ?? r.coverUrl,
      ...(ovr.caption ? { caption: ovr.caption } : {}),
    };
  });
}

function parseIsoDuration(iso: string | undefined): number {
  if (!iso) return 0;
  const match = iso.match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
  if (!match) return 0;
  const hours = parseInt(match[1] || "0", 10);
  const minutes = parseInt(match[2] || "0", 10);
  const seconds = parseInt(match[3] || "0", 10);
  return hours * 3600 + minutes * 60 + seconds;
}

function cleanTitleAndArtist(rawTitle: string, rawChannel: string): { title: string; artist: string } {
  let channel = (rawChannel || "").replace(/\s*-\s*Topic$/i, "").trim();
  let title = (rawTitle || "").trim();

  // Strip common YouTube noise suffixes
  title = title
    .replace(/\s*\((?:Official\s*(?:Music\s*)?(?:Video|Audio|Lyric\s*Video|Visualizer)|Lyrics?|Audio|Visualizer|HD|4K|Explicit)\)/gi, "")
    .replace(/\s*\[(?:Official\s*(?:Music\s*)?(?:Video|Audio|Lyric\s*Video|Visualizer)|Lyrics?|Audio|Visualizer|HD|4K|Explicit)\]/gi, "")
    .replace(/\s*-\s*Topic$/i, "")
    .replace(/\s*\((?:feat\.?|ft\.?)[^)]+\)/gi, "")
    .replace(/\s*\[(?:feat\.?|ft\.?)[^\]]+\]/gi, "")
    .replace(/\s+(?:feat\.?|ft\.?)\s+[^-|]+$/gi, "")
    .trim();

  // Check if title has "Artist - Track" format
  const dashMatch = title.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  if (dashMatch) {
    const beforeDash = dashMatch[1].trim();
    const afterDash = dashMatch[2].trim();
    if (!rawChannel.toLowerCase().endsWith("- topic")) {
      return {
        artist: beforeDash || channel || "Unknown Artist",
        title: afterDash || title,
      };
    }
    // Even if channel is "- Topic", if beforeDash matches channel, strip it from title
    if (beforeDash.toLowerCase() === channel.toLowerCase()) {
      title = afterDash;
    }
  }

  return {
    title: title || rawTitle,
    artist: channel || "Unknown Artist",
  };
}

function buildBlurb(
  description: string,
  addedDate: Date,
  rank: number,
  total: number,
  playlistName: string,
  timelineMode: "rank" | "calendar",
  overrideBlurb?: string
): string {
  if (overrideBlurb && overrideBlurb.trim()) {
    return overrideBlurb.trim();
  }

  let fallback: string;
  if (timelineMode === "rank") {
    const tier = getRankTier(rank);
    fallback = `Ranked #${rank} of ${total} in ${playlistName} · ${tier.label}.`;
  } else {
    const day = addedDate.getUTCDate();
    const monthFull = MONTHS_FULL[addedDate.getUTCMonth()];
    fallback = `Added to ${playlistName} on ${day} ${monthFull}.`;
  }

  if (!description) return fallback;

  const lines = description
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => {
      if (!l) return false;
      if (/^https?:\/\//i.test(l)) return false;
      if (/^auto-generated by youtube/i.test(l)) return false;
      if (/^provided to youtube by/i.test(l)) return false;
      if (/^℗|^©|released on:/i.test(l)) return false;
      return true;
    });

  if (lines.length === 0) return fallback;
  const combined = lines.slice(0, 2).join(" ");
  if (combined.length <= 140) return combined;
  return combined.slice(0, 137).trimEnd() + "...";
}

function loadOverrides(): Record<string, ReleaseOverride> {
  return (overrides as Record<string, ReleaseOverride>) || {};
}

export function resolvePlaylistId(env: Record<string, string | undefined>): string {
  const active = config.playlist;
  const envId = (env.YT_PLAYLIST_ID ?? process.env.YT_PLAYLIST_ID ?? "").trim();
  return envId || active.id;
}

export async function fetchPlaylistReleases(
  env: Record<string, string | undefined>
): Promise<{ playlistId: string; releases: Release[] }> {
  const active = config.playlist;
  const apiKey = (env.YT_API_KEY ?? process.env.YT_API_KEY ?? "").trim();
  const playlistId = resolvePlaylistId(env);

  if (!apiKey) {
    throw new PlaylistApiError("Missing YT_API_KEY in environment (.env.local)", 500, playlistId);
  }

  const overrides = loadOverrides();
  const now = Date.now();
  const cacheKey = `v${CACHE_VERSION}:${playlistId}:${active.sort}:${active.codePrefix}:${active.timeline}`;
  const diskCachePath = getDiskCachePath(playlistId, active.sort, active.codePrefix, active.timeline);

  let cachedEntry = memoryCache.get(cacheKey) || null;
  if (!cachedEntry) {
    try {
      if (fs.existsSync(diskCachePath)) {
        const parsed = JSON.parse(fs.readFileSync(diskCachePath, "utf-8")) as CachedPlaylistEntry;
        if (parsed && parsed.cacheKey === cacheKey && parsed.cacheVersion === CACHE_VERSION) {
          cachedEntry = parsed;
          memoryCache.set(cacheKey, parsed);
        }
      }
    } catch {
      // ignore disk cache read errors
    }
  }

  if (
    cachedEntry &&
    cachedEntry.cacheKey === cacheKey &&
    now - cachedEntry.timestamp < CACHE_TTL_MS
  ) {
    return {
      playlistId,
      releases: applyOverridesToReleases(cachedEntry.releases, overrides),
    };
  }

  // 1. Fetch all playlistItems pages (preserving exact YouTube order and duplicate songs)
  interface RawPlaylistItem {
    videoId: string;
    title: string;
    description: string;
    channelTitle: string;
    addedAt: string;
    thumbnails: Record<string, { url: string; width?: number; height?: number }>;
  }

  const rawItems: RawPlaylistItem[] = [];
  let pageToken = "";

  do {
    const url = new URL("https://www.googleapis.com/youtube/v3/playlistItems");
    url.searchParams.set("part", "snippet,contentDetails");
    url.searchParams.set("maxResults", "50");
    url.searchParams.set("playlistId", playlistId);
    url.searchParams.set("key", apiKey);
    if (pageToken) {
      url.searchParams.set("pageToken", pageToken);
    }

    const res = await fetchWithRetry(url.toString());
    if (!res.ok) {
      const errBody = await res.text();
      throw new PlaylistApiError(
        `YouTube playlistItems.list failed (${res.status}) for playlist ${playlistId}: ${errBody}`,
        res.status,
        playlistId
      );
    }

    const data = (await res.json()) as any;
    const items = data.items || [];
    for (const item of items) {
      const snippet = item.snippet;
      if (!snippet) continue;
      const rawTitle = (snippet.title || "").trim();
      if (
        !rawTitle ||
        rawTitle === "Deleted video" ||
        rawTitle === "Private video"
      ) {
        continue;
      }
      const videoId = item.contentDetails?.videoId || snippet.resourceId?.videoId;
      if (!videoId) continue;

      rawItems.push({
        videoId,
        title: rawTitle,
        description: snippet.description || "",
        channelTitle: snippet.videoOwnerChannelTitle || snippet.channelTitle || "",
        addedAt: snippet.publishedAt || item.contentDetails?.videoPublishedAt || new Date().toISOString(),
        thumbnails: snippet.thumbnails || {},
      });
    }

    pageToken = data.nextPageToken || "";
  } while (pageToken);

  // 2. Call videos.list in batches of 50 unique videoIds for duration and embeddable
  const videoDetailsMap = new Map<
    string,
    {
      durationSec: number;
      embeddable: boolean;
      thumbnails?: Record<string, { url: string }>;
      description?: string;
      channelTitle?: string;
    }
  >();

  const uniqueVideoIds = Array.from(new Set(rawItems.map((it) => it.videoId)));
  for (let i = 0; i < uniqueVideoIds.length; i += 50) {
    const batchIds = uniqueVideoIds.slice(i, i + 50);
    const url = new URL("https://www.googleapis.com/youtube/v3/videos");
    url.searchParams.set("part", "snippet,contentDetails,status");
    url.searchParams.set("id", batchIds.join(","));
    url.searchParams.set("key", apiKey);

    const res = await fetchWithRetry(url.toString());
    if (!res.ok) {
      const errBody = await res.text();
      throw new PlaylistApiError(
        `YouTube videos.list failed (${res.status}) for playlist ${playlistId}: ${errBody}`,
        res.status,
        playlistId
      );
    }

    const data = (await res.json()) as any;
    for (const v of data.items || []) {
      videoDetailsMap.set(v.id, {
        durationSec: parseIsoDuration(v.contentDetails?.duration),
        embeddable: v.status?.embeddable !== false,
        thumbnails: v.snippet?.thumbnails,
        description: v.snippet?.description,
        channelTitle: v.snippet?.channelTitle,
      });
    }
  }

  // 3. Sort by addedAt ascending only when active.sort === "added".
  // When active.sort === "playlist", keep YouTube's order as the ranking.
  const sortedItems = [...rawItems];
  if (active.sort === "added") {
    sortedItems.sort((a, b) => new Date(a.addedAt).getTime() - new Date(b.addedAt).getTime());
  }

  // 4. Construct preliminary Release objects (rank = position + 1, total = count)
  const total = sortedItems.length;
  const prelim = sortedItems.map((item, idx) => {
    const rank = idx + 1;
    const vDetail = videoDetailsMap.get(item.videoId);
    const ovr = overrides[item.videoId] || {};
    const channelRaw = item.channelTitle || vDetail?.channelTitle || "";
    const { title, artist } = cleanTitleAndArtist(item.title, channelRaw);

    const addedDate = new Date(item.addedAt);
    const day = String(addedDate.getUTCDate()).padStart(2, "0");
    const monthIdx = addedDate.getUTCMonth();
    const addedLabel = `${parseInt(day, 10)} ${MONTHS_SHORT[monthIdx]}`;

    const thumbs = vDetail?.thumbnails || item.thumbnails || {};
    const bestThumb =
      ovr.coverUrl ||
      thumbs.maxres?.url ||
      thumbs.standard?.url ||
      thumbs.high?.url ||
      thumbs.medium?.url ||
      thumbs.default?.url ||
      `https://i.ytimg.com/vi/${item.videoId}/hqdefault.jpg`;

    const code = `${active.codePrefix}-${String(rank).padStart(3, "0")}`;
    const desc = vDetail?.description || item.description || "";
    const blurb = buildBlurb(desc, addedDate, rank, total, active.name, active.timeline, ovr.blurb);

    const spineColor = DEFAULT_SPINE_PALETTE[idx % DEFAULT_SPINE_PALETTE.length];
    const labelColor = DEFAULT_LABEL_PALETTE[idx % DEFAULT_LABEL_PALETTE.length];

    return {
      id: item.videoId,
      rank,
      total,
      code,
      title,
      artist,
      addedAt: item.addedAt,
      addedLabel,
      month: monthIdx,
      genre: ovr.genre || "",
      durationSec: vDetail?.durationSec ?? 0,
      embeddable: vDetail?.embeddable ?? true,
      coverUrl: bestThumb,
      spineColor,
      labelColor,
      blurb,
      ...(ovr.caption ? { caption: ovr.caption } : {}),
      tracks: [] as { n: number; title: string; durationSec: number }[],
    };
  });

  // 5. Populate tracks: selected song first, then next 4 on the shelf/ranking (wrapping)
  const releases: Release[] = prelim.map((rel, idx) => {
    const count = Math.min(5, Math.max(1, total));
    const tracks: { n: number; title: string; durationSec: number }[] = [];
    for (let k = 0; k < count; k++) {
      const target = prelim[(idx + k) % total];
      tracks.push({
        n: active.timeline === "rank" ? target.rank : k + 1,
        title: target.title,
        durationSec: target.durationSec,
      });
    }
    return {
      ...rel,
      tracks,
    };
  });

  const entry: CachedPlaylistEntry = {
    cacheVersion: CACHE_VERSION,
    cacheKey,
    timestamp: now,
    playlistId,
    sort: active.sort,
    codePrefix: active.codePrefix,
    timeline: active.timeline,
    releases,
  };
  memoryCache.set(cacheKey, entry);

  try {
    fs.mkdirSync(path.dirname(diskCachePath), { recursive: true });
    fs.writeFileSync(diskCachePath, JSON.stringify(entry), "utf-8");
  } catch {
    // ignore disk cache write errors
  }

  return {
    playlistId,
    releases: applyOverridesToReleases(releases, overrides),
  };
}

// Vercel Serverless Function handler
export default async function handler(req: any, res: any) {
  const env = process.env as Record<string, string | undefined>;
  const resolvedId = resolvePlaylistId(env);
  res.setHeader("X-Playlist-Id", resolvedId);

  try {
    const { playlistId, releases } = await fetchPlaylistReleases(env);
    res.setHeader("X-Playlist-Id", playlistId);
    res.setHeader("Cache-Control", "public, max-age=600, s-maxage=600, stale-while-revalidate=60");
    res.setHeader("Content-Type", "application/json");
    res.statusCode = 200;
    res.end(JSON.stringify(releases));
  } catch (err: any) {
    const status =
      typeof err?.httpStatus === "number" && err.httpStatus >= 400 && err.httpStatus < 600
        ? err.httpStatus
        : 500;
    const errPlaylistId = err?.playlistId || resolvedId;
    console.error(
      `[/api/playlist] Error (status=${status}, playlistId=${errPlaylistId}):`,
      err?.message || err
    );
    res.statusCode = status;
    res.setHeader("X-Playlist-Id", errPlaylistId);
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify({
        error: true,
        httpStatus: status,
        playlistId: errPlaylistId,
        message: err?.message || "Failed to fetch YouTube playlist",
      })
    );
  }
}
