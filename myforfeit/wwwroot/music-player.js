const sdkUrl = "https://js-cdn.music.apple.com/musickit/v3/musickit.js";
let sdkPromise;
let applePromise;

function loadSdk() {
    if (window.MusicKit) return Promise.resolve(window.MusicKit);
    sdkPromise ??= new Promise((resolve, reject) => {
        const script = document.createElement("script");
        const ready = () => {
            document.removeEventListener("musickitloaded", ready);
            resolve(window.MusicKit);
        };
        document.addEventListener("musickitloaded", ready);
        script.src = sdkUrl;
        script.async = true;
        script.addEventListener("load", () => {
            if (window.MusicKit) ready();
        }, { once: true });
        script.addEventListener("error", () => {
            document.removeEventListener("musickitloaded", ready);
            script.remove();
            reject(new Error("Couldn’t load Apple Music. Check your connection and reload."));
        }, { once: true });
        document.head.append(script);
    }).catch(error => {
        sdkPromise = undefined;
        throw error;
    });
    return sdkPromise;
}

export function createPlayer(audio, picker, callback, initialRate) {
    const files = new Map();
    let music, source, objectUrl;
    let fileQueue = [];
    let fileIndex = -1;
    let rate = initialRate;
    let disposed = false;
    let appleQueueReady = false;

    function notify(method, ...args) {
        if (!disposed) callback.invokeMethodAsync(method, ...args).catch(console.error);
    }

    function fileState(error = null) {
        if (source === "files")
            notify("PlaybackChanged", source, fileIndex, !audio.paused && !audio.ended, error);
    }

    function applyRate() {
        if (source === "apple" && music) {
            music.defaultPlaybackRate = rate;
            music.playbackRate = rate;
            return;
        }
        audio.defaultPlaybackRate = rate;
        audio.playbackRate = rate;
    }

    function appleState() {
        if (source !== "apple" || !appleQueueReady) return;
        applyRate();
        notify("PlaybackChanged", source, music.nowPlayingItemIndex ?? -1, music.isPlaying, null);
    }

    function appleError() {
        if (source === "apple")
            notify("PlaybackChanged", source, -1, false, "Apple Music couldn’t play this track.");
    }

    function releaseFile() {
        audio.pause();
        audio.removeAttribute("src");
        audio.load();
        if (objectUrl) URL.revokeObjectURL(objectUrl);
        objectUrl = undefined;
    }

    async function playFile(index) {
        releaseFile();
        fileIndex = index;
        objectUrl = URL.createObjectURL(files.get(fileQueue[index]).file);
        audio.src = objectUrl;
        applyRate();
        fileState();
        await audio.play();
    }

    function fileEnded() {
        if (source !== "files") return;
        if (fileIndex + 1 < fileQueue.length)
            playFile(fileIndex + 1).catch(() => fileState("Tap Play to continue the playlist."));
        else
            fileState();
    }

    function fileError() {
        if (objectUrl) fileState("This MP3 couldn’t be played.");
    }

    function filesChanged() {
        let rejected = 0;
        for (const file of picker.files) {
            if (!/\.mp3$/i.test(file.name) && file.type !== "audio/mpeg") {
                rejected++;
                continue;
            }
            const id = "files:" + JSON.stringify([file.name, file.size, file.lastModified]);
            const track = { id, title: file.name.replace(/\.mp3$/i, ""), artist: "MP3 file", artwork: null };
            files.set(id, { file, track });
        }
        picker.value = "";
        notify("FilesAdded", Array.from(files.values(), item => item.track),
            rejected ? "Choose MP3 files to add them to the library." : null);
    }

    const audioListeners = {
        play: () => fileState(),
        pause: () => fileState(),
        ended: fileEnded,
        loadedmetadata: () => { if (source === "files") applyRate(); },
        error: fileError,
    };
    const appleListeners = {
        nowPlayingItemDidChange: appleState,
        playbackStateDidChange: appleState,
        mediaPlaybackError: appleError,
    };
    for (const [event, handler] of Object.entries(audioListeners)) audio.addEventListener(event, handler);
    picker.addEventListener("change", filesChanged);

    return {
        async prepareApple(token) {
            applePromise ??= (async () => {
                const sdk = await loadSdk();
                await sdk.configure({ developerToken: token, app: { name: "My Apps", build: "1.0" } });
                return sdk.getInstance();
            })().catch(error => {
                applePromise = undefined;
                throw error;
            });
            const instance = await applePromise;
            if (disposed) return;
            music = instance;
            for (const [event, handler] of Object.entries(appleListeners)) music.addEventListener(event, handler);
        },

        async loadApple() {
            if (!music.isAuthorized) await music.authorize();

            const tracks = new Map();
            let path = "/v1/me/library/songs";
            const visited = new Set();
            while (path && !disposed) {
                if (visited.has(path)) throw new Error("Apple Music repeated a library page. Try refreshing.");
                visited.add(path);
                const response = await music.api.music(path);
                const page = response.data;
                for (const song of page.data) {
                    const attributes = song.attributes;
                    const artwork = attributes?.artwork?.url;
                    tracks.set(song.id, {
                        id: `apple:${song.id}`,
                        title: attributes?.name || "Untitled song",
                        artist: attributes?.artistName || "Unknown artist",
                        artwork: artwork?.replaceAll("{w}", "160").replaceAll("{h}", "160") ?? null,
                    });
                }
                if (page.next) {
                    const next = new URL(page.next, "https://api.music.apple.com");
                    if (next.origin !== "https://api.music.apple.com" || next.pathname !== "/v1/me/library/songs")
                        throw new Error("Apple Music returned an unexpected library page.");
                    path = next.pathname + next.search;
                } else {
                    path = null;
                }
            }
            return [...tracks.values()];
        },

        async start(nextSource, ids) {
            const previousSource = source;
            source = nextSource;
            appleQueueReady = false;
            if (previousSource === "files") releaseFile();
            if (source === "files") {
                if (previousSource === "apple") music.pause();
                fileQueue = ids;
                await playFile(0);
                return;
            }

            applyRate();
            const queue = await music.setQueue({
                librarySongs: ids.map(id => id.slice("apple:".length)),
                startPlaying: true,
            });
            if (disposed) {
                music.pause();
                return;
            }
            if (!queue || music.queueIsEmpty) throw new Error("Apple Music couldn’t load the selected songs.");
            appleQueueReady = true;
            appleState();
        },

        async toggle() {
            if (source === "files") {
                if (audio.paused) await audio.play();
                else audio.pause();
            } else if (source === "apple" && appleQueueReady) {
                if (music.isPlaying) await music.pause();
                else await music.play();
                appleState();
            } else {
                throw new Error("Choose a song to start playback.");
            }
        },

        async move(offset) {
            if (source === "files") {
                const next = fileIndex + offset;
                if (next >= 0 && next < fileQueue.length) await playFile(next);
            } else if (source === "apple" && appleQueueReady) {
                if (offset < 0) await music.skipToPreviousItem();
                else await music.skipToNextItem();
                appleState();
            }
        },

        setRate(value) {
            rate = value;
            applyRate();
        },

        dispose() {
            disposed = true;
            picker.removeEventListener("change", filesChanged);
            for (const [event, handler] of Object.entries(audioListeners)) audio.removeEventListener(event, handler);
            if (music) {
                for (const [event, handler] of Object.entries(appleListeners)) music.removeEventListener(event, handler);
                if (source === "apple") music.pause();
            }
            if (objectUrl) releaseFile();
            files.clear();
        },
    };
}
