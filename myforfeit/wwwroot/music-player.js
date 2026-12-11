export function createPlayer(audio, picker, callback, initialRate, timeline) {
    const files = new Map();
    const scrubber = timeline.querySelector("input");
    const elapsed = timeline.querySelector("[data-elapsed]");
    const remaining = timeline.querySelector("[data-remaining]");
    let objectUrl;
    let queue = [];
    let index = -1;
    let rate = initialRate;
    let repeat = "off";
    let disposed = false;

    function notify(method, ...args) {
        if (!disposed) callback.invokeMethodAsync(method, ...args).catch(console.error);
    }

    function canSeek() {
        return Boolean(objectUrl) && Number.isFinite(audio.duration) && audio.duration > 0;
    }

    function playbackState(error = null) {
        if (objectUrl)
            notify("PlaybackChanged", index, !audio.paused && !audio.ended, canSeek(), error);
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
        updateTimeline();
    }

    async function playFile(position) {
        releaseFile();
        index = position;
        objectUrl = URL.createObjectURL(files.get(queue[index]));
        audio.src = objectUrl;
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

    function folderChanged() {
        const selected = Array.from(picker.files);
        picker.value = "";
        if (selected.length === 0) return;

        const relativePath = selected[0].webkitRelativePath ?? "";
        if (!relativePath.includes("/")) {
            notify("FolderSelected", null, null, "This browser couldn’t open a folder. On iPhone, use Safari on iOS 18.4 or later.");
            return;
        }
        const folderName = relativePath.split("/")[0];

        const mp3s = selected.filter(file => /\.mp3$/i.test(file.name))
            .sort((left, right) => left.webkitRelativePath.localeCompare(right.webkitRelativePath));
        if (mp3s.length === 0) {
            notify("FolderSelected", null, null, "That folder has no MP3 files.");
            return;
        }

        releaseFile();
        files.clear();
        queue = [];
        index = -1;
        const tracks = mp3s.map(file => {
            // Keep the existing tag key when reopening a previously tagged file.
            const fileId = "files:" + JSON.stringify([file.name, file.size, file.lastModified]);
            const path = file.webkitRelativePath;
            const id = files.has(fileId) ? fileId + ":" + path : fileId;
            files.set(id, file);
            return {
                id,
                title: file.name.replace(/\.mp3$/i, ""),
                folder: path.slice(0, path.lastIndexOf("/")),
            };
        });
        notify("FolderSelected", tracks, folderName, null);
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
            picker.removeEventListener("change", folderChanged);
            scrubber.removeEventListener("input", scrub);
            for (const [event, handler] of Object.entries(audioListeners)) audio.removeEventListener(event, handler);
            releaseFile();
            files.clear();
        },
    };
}
