import { posix, win32 } from "node:path";

export type Env = Readonly<Record<string, string | undefined>>;
/** Where this runs. Everything in here only reads it, so a test can be any machine. */
export type Machine = { env: Env; platform: NodeJS.Platform; home: string };

export type AppPaths = {
  /** `ALM_TOOLS_DIR`: the programs and models ALM downloads, and which of them a person chose. `ALM_MODEL_DIR` is its older name. */
  tools: string;
  /** `ALM_FFMPEG_DIR`: FFmpeg and ffprobe. Without it, `tool()` looks for the one ALM installed. */
  ffmpeg?: string;
  /** `ALM_DATA_DIR`: the studio's database. */
  data: string;
  /** `ALM_MEDIA_DIR`: people's files. */
  media: string;
  /** `ALM_CACHE_DIR`: what can be fetched or made again. */
  cache: string;
  /** `ALM_WORK_DIR`: the worker's cache and files in progress. */
  work: string;
  config: string;
};

const APP = ["spaghettisoft", "alm"] as const;

/** The folders this system wants an app to use, unless a setting names another. */
export function appPaths({ env, platform, home }: Machine): AppPaths {
  const { join, isAbsolute } = platform === "win32" ? win32 : posix;
  /** The XDG rules say to ignore a folder that isn't absolute. */
  const base = (name: string, ...fallback: string[]): string => {
    const set = readEnv(env, name, platform);
    return set && isAbsolute(set) ? set : join(home, ...fallback);
  };
  const folders = (): { root: string; cache: string; config: string } => {
    if (platform === "win32" || platform === "darwin") {
      const root = platform === "win32" ? join(base("LOCALAPPDATA", "AppData", "Local"), ...APP) : join(home, "Library", "Application Support", ...APP);
      return { root, cache: join(root, "cache"), config: join(root, "config") };
    }
    return {
      root: join(base("XDG_DATA_HOME", ".local", "share"), ...APP),
      cache: join(base("XDG_CACHE_HOME", ".cache"), ...APP),
      config: join(base("XDG_CONFIG_HOME", ".config"), ...APP),
    };
  };
  const { root, cache, config } = folders();
  const ffmpeg = readEnv(env, "ALM_FFMPEG_DIR", platform);
  return {
    tools: readEnv(env, "ALM_TOOLS_DIR", platform) ?? readEnv(env, "ALM_MODEL_DIR", platform) ?? join(root, "tools"),
    ...(ffmpeg && { ffmpeg }),
    data: readEnv(env, "ALM_DATA_DIR", platform) ?? join(root, "data"),
    media: readEnv(env, "ALM_MEDIA_DIR", platform) ?? join(root, "media"),
    cache: readEnv(env, "ALM_CACHE_DIR", platform) ?? cache,
    work: readEnv(env, "ALM_WORK_DIR", platform) ?? join(root, "work"),
    config,
  };
}

/** One setting, or nothing when it is empty. Windows doesn't care how a name is written, and often says `Path`. */
export function readEnv(env: Env, name: string, platform: NodeJS.Platform): string | undefined {
  const key = platform === "win32" ? Object.keys(env).find((one) => one.toUpperCase() === name.toUpperCase()) : name;
  return (key && env[key]) || undefined;
}
