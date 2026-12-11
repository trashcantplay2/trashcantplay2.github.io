import { restoreFolder, saveFolder } from "./music-folder.js";
import { readMp3Metadata, readMp3Cover } from "./music-cover.js";

export function createPlayer(audio, picker, callback, initialRate, timeline, coverImage, musicView) {
    const files = new Map();
    const scrubber = timeline.querySelector("input");
    const elapsed = timeline.querySelector("[data-elapsed]");
    const remaining = timeline.querySelector("[data-remaining]");
    const mediaSession = navigator.mediaSession;
    let objectUrl;
    let coverUrl;
    let queue = [];
    let index = -1;
    let rate = initialRate;
    let repeat = "off";
    let disposed = false;

    function updateRollingTitles() {
        const titles = [...musicView.querySelectorAll(".rolling-title")];
        // Read widths before changing styles so the visible library rows share a layout pass.
        const distances = titles.map(viewport =>
            Math.ceil(viewport.firstElementChild.getBoundingClientRect().width - viewport.clientWidth));
        for (const [index, viewport] of titles.entries()) {
            const distance = distances[index];
            viewport.toggleAttribute("data-rolling", distance > 1);
            if (distance <= 1) continue;
            viewport.style.setProperty("--roll-distance", `-${distance}px`);
            viewport.style.setProperty("--roll-duration", `${3 + distance / 28}s`);
        }
    }

    const titleResize = new ResizeObserver(updateRollingTitles);
    titleResize.observe(musicView);
    const titleText = new MutationObserver(updateRollingTitles);
    const titleChanges = { characterData: true, childList: true, subtree: true };
    titleText.observe(musicView.querySelector(".now-playing .rolling-title"), titleChanges);
    titleText.observe(musicView.querySelector(".library"), titleChanges);
    titleText.observe(musicView.querySelector(".queue-region"), titleChanges);
    updateRollingTitles();

    function clearCover() {
        coverImage.hidden = true;
        coverImage.removeAttribute("src");
        if (coverUrl) URL.revokeObjectURL(coverUrl);
        coverUrl = undefined;
    }

    function showCover() {
        if (!coverUrl || coverImage.currentSrc !== coverUrl) return;
        coverImage.hidden = false;
        if (mediaSession?.metadata) {
            mediaSession.metadata.artwork = [{
                src: coverUrl,
                sizes: `${coverImage.naturalWidth}x${coverImage.naturalHeight}`,
            }];
        }
    }

    async function loadCover(file, trackUrl) {
        const cover = await readMp3Cover(file);
        if (!cover || disposed || objectUrl !== trackUrl) return;
        coverUrl = URL.createObjectURL(cover);
        coverImage.src = coverUrl;
    }

    coverImage.addEventListener("load", showCover);
    coverImage.addEventListener("error", clearCover);

    function notify(method, ...args) {
        if (!disposed) callback.invokeMethodAsync(method, ...args).catch(console.error);
    }

    function canSeek() {
        return Boolean(objectUrl) && Number.isFinite(audio.duration) && audio.duration > 0;
    }

    function playbackState(error = null) {
        if (!objectUrl) return;
        const playing = !audio.paused && !audio.ended;
        if (mediaSession) mediaSession.playbackState = playing ? "playing" : "paused";
        notify("PlaybackChanged", index, playing, canSeek(), error);
    }

    function formatTime(seconds) {
        const whole = Math.floor(seconds);
        return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
    }

    function updateTimeline() {
        const ready = canSeek();
        const current = ready ? audio.currentTime : 0;
        const left = ready ? Math.max(0, audio.duration - current) : 0;
        const percent = ready ? (current / audio.duration) * 100 : 0;
        scrubber.disabled = !ready;
        scrubber.value = percent;
        scrubber.style.setProperty("--progress", `${percent}%`);
        scrubber.setAttribute("aria-valuetext", `${formatTime(current)} of ${formatTime(current + left)}`);
        elapsed.textContent = formatTime(current);
        remaining.textContent = "−" + formatTime(left);
    }

    function scrub() {
        if (canSeek()) audio.currentTime = (Number(scrubber.value) / 100) * audio.duration;
        updateTimeline();
    }

    function applyRate() {
        audio.defaultPlaybackRate = rate;
        audio.playbackRate = rate;
    }

    function releaseFile() {
        if (!objectUrl) return;
        const previousUrl = objectUrl;
        objectUrl = undefined;
        audio.pause();
        audio.removeAttribute("src");
        audio.load();
        URL.revokeObjectURL(previousUrl);
        clearCover();
        if (mediaSession) {
            mediaSession.metadata = null;
            mediaSession.playbackState = "none";
        }
        updateTimeline();
    }

    async function playFile(position) {
        releaseFile();
        index = position;
        const { file, track } = files.get(queue[index]);
        objectUrl = URL.createObjectURL(file);
        audio.src = objectUrl;
        if (mediaSession && typeof MediaMetadata === "function")
            mediaSession.metadata = new MediaMetadata({ title: track.title, artwork: [] });
        loadCover(file, objectUrl).catch(error => console.warn("Couldn't read MP3 cover art", error));
        applyRate();
        playbackState();
        await audio.play();
    }

    function fileEnded() {
        if (!objectUrl) return;
        const next = index + 1;
        if (next < queue.length || repeat === "all")
            playFile(next % queue.length).catch(() => playbackState("Tap Play to continue the playlist."));
        else {
            updateTimeline();
            playbackState();
        }
    }

    function loadLibrary(entries) {
        releaseFile();
        files.clear();
        queue = [];
        index = -1;
        for (const entry of entries) files.set(entry.track.id, entry);
    }

    async function loadSearchMetadata(entries) {
        const metadata = {};
        for (const entry of entries) {
            const { file, track } = entry;
            if (disposed || files.get(track.id) !== entry) return;
            try {
                track.metadata ??= await readMp3Metadata(file);
                metadata[track.id] = track.metadata;
            } catch (error) {
                console.warn("Couldn't read MP3 metadata", track.title, error);
                if (track.artists?.length) metadata[track.id] = { title: "", album: "", artists: track.artists };
            }
        }
        if (entries.length && files.get(entries[0].track.id) === entries[0])
            notify("SearchMetadataLoaded", metadata);
    }

    async function folderChanged() {
        const selected = Array.from(picker.files);
        picker.value = "";
        if (selected.length === 0) return;

        const relativePath = selected[0].webkitRelativePath ?? "";
        if (!relativePath.includes("/")) {
            notify("FolderSelected", null, null, "This browser couldn’t open a folder. On iPhone, use Safari on iOS 18.4 or later.", false);
            return;
        }
        const folderName = relativePath.split("/")[0];

        const mp3s = selected.filter(file => /\.mp3$/i.test(file.name))
            .sort((left, right) => left.webkitRelativePath.localeCompare(right.webkitRelativePath));
        if (mp3s.length === 0) {
            notify("FolderSelected", null, null, "That folder has no MP3 files.", false);
            return;
        }

        const ids = new Set();
        const entries = mp3s.map(file => {
            // Keep the existing tag key when reopening a previously tagged file.
            const fileId = "files:" + JSON.stringify([file.name, file.size, file.lastModified]);
            const path = file.webkitRelativePath;
            const id = ids.has(fileId) ? fileId + ":" + path : fileId;
            ids.add(id);
            return {
                file,
                track: {
                    id,
                    title: file.name.replace(/\.mp3$/i, ""),
                    folder: path.slice(0, path.lastIndexOf("/")),
                },
            };
        });
        loadLibrary(entries);
        notify("FolderSelected", entries.map(({ track }) => track), folderName, null, true);
        try {
            navigator.storage?.persist?.().catch(() => {});
            await loadSearchMetadata(entries);
            await saveFolder(folderName, entries);
            notify("FolderSaved", null);
        } catch (error) {
            console.warn("MP3 folder storage failed", error);
            notify("FolderSaved", "Couldn't save this folder on this device. You can play it now, but you'll need to select it again.");
        }
    }

    const audioListeners = {
        play: () => playbackState(),
        pause: () => playbackState(),
        ended: fileEnded,
        loadedmetadata: () => {
            if (!objectUrl) return;
            applyRate();
            updateTimeline();
            playbackState();
        },
        timeupdate: updateTimeline,
        durationchange: () => {
            updateTimeline();
            playbackState();
        },
        error: () => playbackState("This MP3 couldn’t be played."),
    };
    for (const [event, handler] of Object.entries(audioListeners)) audio.addEventListener(event, handler);
    picker.addEventListener("change", folderChanged);
    scrubber.addEventListener("input", scrub);
    updateTimeline();

    return {
        async restore() {
            try {
                const saved = await restoreFolder();
                if (!saved || disposed) return;
                loadLibrary(saved.entries);
                notify("FolderSelected", saved.entries.map(({ track }) => track), saved.folder, null, false);
                await loadSearchMetadata(saved.entries);
            } catch (error) {
                console.warn("MP3 folder restore failed", error);
                notify("FolderSelected", null, null, "Couldn't restore the saved MP3 folder. Choose it again.", false);
            }
        },

        async start(ids) {
            if (!Array.isArray(ids) || ids.length === 0 || ids.some(id => !files.has(id)))
                throw new Error("This song is no longer available. Choose the MP3 folder again.");
            queue = ids;
            await playFile(0);
        },

        async toggle() {
            if (audio.paused) await audio.play();
            else audio.pause();
        },

        async move(offset) {
            const next = index + offset;
            if (next >= 0 && next < queue.length) await playFile(next);
            else if (repeat === "all" && queue.length > 1) await playFile((next + queue.length) % queue.length);
        },

        async playAt(position) {
            if (position >= 0 && position < queue.length) await playFile(position);
        },

        seek(seconds) {
            if (canSeek()) audio.currentTime = Math.min(audio.duration, Math.max(0, audio.currentTime + seconds));
        },

        setRate(value) {
            rate = value;
            applyRate();
        },

        setRepeat(mode) {
            repeat = mode;
            audio.loop = mode === "one";
        },

        dispose() {
            disposed = true;
            titleResize.disconnect();
            titleText.disconnect();
            coverImage.removeEventListener("load", showCover);
            coverImage.removeEventListener("error", clearCover);
            picker.removeEventListener("change", folderChanged);
            scrubber.removeEventListener("input", scrub);
            for (const [event, handler] of Object.entries(audioListeners)) audio.removeEventListener(event, handler);
            releaseFile();
            files.clear();
        },
    };
}
