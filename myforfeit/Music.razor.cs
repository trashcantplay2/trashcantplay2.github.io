using System.Globalization;
using Microsoft.AspNetCore.Components;
using Microsoft.AspNetCore.Components.Web;
using Microsoft.JSInterop;

namespace myforfeit;

public partial class Music
{
    private static readonly double[] Speeds = [1, 1.1, 1.25, 1.5, 1.75, 2];
    private static readonly StringComparer TagComparer = StringComparer.OrdinalIgnoreCase;

    private ElementReference audio, filePicker, tagInput, timeline, coverImage, musicView;
    private IJSObjectReference? module, player;
    private DotNetObjectReference<Music>? callback;
    private Dictionary<string, string[]> Tags = [];
    private Dictionary<string, string[]> TagOverrides = [];
    private Dictionary<string, MusicSearchMetadata> SearchMetadata = [];
    private List<MusicTrack> Library = [];
    private List<MusicTrack> Queue = [];
    private readonly HashSet<string> SelectedTags = new(TagComparer);
    private string Search = "", TagDraft = "", EditingTitle = "";
    private string? EditingId, Message, FolderName, FolderSaveError;
    private int? RequestedCount = 5;
    private int ActiveIndex = -1;
    private double Rate = 1;
    private RepeatMode Repeat;
    private bool Ready, Busy, Playing, CanSeek, FocusEditor, Disposed, SavingFolder;

    private List<MusicTrack> VisibleSongs
    {
        get
        {
            var query = Search.Trim();
            return query.Length == 0 ? Library : Library.Where(song => MatchesSearch(song, query)).ToList();
        }
    }

    private bool MatchesSearch(MusicTrack song, string query)
    {
        bool ContainsQuery(string value) => value.Contains(query, StringComparison.OrdinalIgnoreCase);
        return ContainsQuery(song.Title + ".mp3") || ContainsQuery(song.Folder) ||
            (SearchMetadata.TryGetValue(song.Id, out var metadata) &&
                (ContainsQuery(metadata.Title) || ContainsQuery(metadata.Album) || metadata.Artists.Any(ContainsQuery)));
    }
    private IEnumerable<string> AvailableTags => Library.SelectMany(TagsFor).Distinct(TagComparer).OrderBy(tag => tag, TagComparer);
    private IEnumerable<MusicTrack> EligibleSongs => Library.Where(song =>
        SelectedTags.Count == 0 || TagsFor(song).Any(SelectedTags.Contains));
    private int EligibleCount => EligibleSongs.Count();

    private void ToggleTag(string tag)
    {
        if (!SelectedTags.Add(tag))
            SelectedTags.Remove(tag);
    }
    private MusicTrack? CurrentTrack => ActiveIndex >= 0 && ActiveIndex < Queue.Count ? Queue[ActiveIndex] : null;
    private string RateValue => FormatRate(Rate);
    private string RepeatLabel => Repeat switch
    {
        RepeatMode.All => "Repeat playlist",
        RepeatMode.One => "Repeat one song",
        _ => "Repeat off"
    };
    private bool CanMovePrevious => ActiveIndex > 0 || CanWrapQueue;
    private bool CanMoveNext => ActiveIndex >= 0 && (ActiveIndex < Queue.Count - 1 || CanWrapQueue);
    private bool CanWrapQueue => Repeat == RepeatMode.All && Queue.Count > 1;
    private static string FormatRate(double rate) => rate.ToString("0.##", CultureInfo.InvariantCulture);
    private string[] TagsFor(MusicTrack song)
    {
        if (TagOverrides.TryGetValue(song.Id, out var custom))
            return custom;
        return (Tags.GetValueOrDefault(song.Id) ?? [])
            .Union(SearchMetadata.GetValueOrDefault(song.Id)?.Artists ?? [], TagComparer).ToArray();
    }

    protected override async Task OnAfterRenderAsync(bool firstRender)
    {
        if (FocusEditor)
        {
            FocusEditor = false;
            await tagInput.FocusAsync();
        }
        if (!firstRender)
            return;

        try
        {
            Tags = await Storage.GetItemAsync<Dictionary<string, string[]>>("music.tags") ?? [];
            TagOverrides = await Storage.GetItemAsync<Dictionary<string, string[]>>("music.tagOverrides") ?? [];
            var saved = await Storage.GetItemAsync<double>("music.speed");
            Rate = Speeds.Contains(saved) ? saved : 1;
        }
        catch (Exception ex) when (ex is JSException or System.Text.Json.JsonException)
        {
            Message = "Couldn’t load saved music preferences.";
        }

        try
        {
            module = await JS.InvokeAsync<IJSObjectReference>("import", "./music-player.js");
            if (Disposed)
            {
                await module.DisposeAsync();
                return;
            }
            callback = DotNetObjectReference.Create(this);
            player = await module.InvokeAsync<IJSObjectReference>("createPlayer", audio, filePicker, callback, Rate, timeline,
                coverImage, musicView);
            if (Disposed)
            {
                await ReleasePlayer();
                return;
            }
            Ready = true;
            await player.InvokeVoidAsync("restore");
        }
        catch (JSException)
        {
            Message = "Couldn’t initialize the music player. Reload the page to try again.";
        }
        if (!Disposed)
            StateHasChanged();
    }

    private async Task BuildPlaylist()
    {
        var matches = EligibleSongs.ToArray();
        if (RequestedCount is not int count || count < 1 || count > matches.Length)
        {
            Message = $"Enter a song count from 1 to {matches.Length}.";
            return;
        }
        Random.Shared.Shuffle(matches);
        await Start(matches.Take(count).ToList());
    }

    private async Task Start(List<MusicTrack> tracks) => await Run(async () =>
    {
        Queue = tracks;
        ActiveIndex = 0;
        Playing = CanSeek = false;
        // Pass the IDs as one JS argument instead of expanding them into the interop params array.
        await player!.InvokeVoidAsync("start", (object)tracks.Select(track => track.Id).ToArray());
    });

    private Task Toggle() => Run(() => player!.InvokeVoidAsync("toggle").AsTask());
    private Task Move(int offset) => Run(() => player!.InvokeVoidAsync("move", offset).AsTask());
    private Task PlayQueuedSong(MusicTrack song) =>
        Run(() => player!.InvokeVoidAsync("playAt", Queue.IndexOf(song)).AsTask());
    private Task Seek(int seconds) => Run(() => player!.InvokeVoidAsync("seek", seconds).AsTask());

    private Task CycleRepeat() => Run(async () =>
    {
        var next = Repeat switch
        {
            RepeatMode.Off => RepeatMode.All,
            RepeatMode.All => RepeatMode.One,
            _ => RepeatMode.Off
        };
        await player!.InvokeVoidAsync("setRepeat", next.ToString().ToLowerInvariant());
        Repeat = next;
    });

    private enum RepeatMode { Off, All, One }

    private async Task ChangeSpeed(ChangeEventArgs args)
    {
        if (!double.TryParse(args.Value?.ToString(), CultureInfo.InvariantCulture, out var rate) || !Speeds.Contains(rate))
            return;
        await Run(async () =>
        {
            await player!.InvokeVoidAsync("setRate", rate);
            Rate = rate;
            await Storage.SetItemAsync("music.speed", rate);
        });
    }

    private void Edit(MusicTrack song)
    {
        EditingId = song.Id;
        EditingTitle = song.Title;
        TagDraft = string.Join("\n", TagsFor(song));
        FocusEditor = true;
    }

    private async Task SaveTags()
    {
        if (EditingId is not string id)
            return;
        await Run(async () =>
        {
            var values = TagDraft.Split('\n', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries)
                .Distinct(TagComparer).ToArray();
            var updated = new Dictionary<string, string[]>(TagOverrides) { [id] = values };
            await Storage.SetItemAsync("music.tagOverrides", updated);
            TagOverrides = updated;
            SelectedTags.IntersectWith(AvailableTags);
            CloseEditor();
        });
    }

    private void CloseEditor() => EditingId = null;
    private void HandleEditorKey(KeyboardEventArgs args)
    {
        if (args.Key == "Escape")
            CloseEditor();
    }

    private async Task Run(Func<Task> action)
    {
        if (Busy || !Ready || Disposed)
            return;
        Busy = true;
        Message = null;
        try
        {
            await action();
        }
        catch (JSException ex)
        {
            Message = ErrorText(ex);
        }
        finally
        {
            Busy = false;
        }
    }

    private static string ErrorText(JSException ex) => ex.Message.Split('\n')[0];

    [JSInvokable]
    public Task FolderSelected(List<MusicTrack>? tracks, string? folder, string? notice, bool saving) => InvokeAsync(() =>
    {
        if (Disposed)
            return;
        if (tracks is not null)
        {
            Library = tracks;
            SearchMetadata = [];
            FolderName = folder;
            SavingFolder = saving;
            FolderSaveError = null;
            Queue = [];
            ActiveIndex = -1;
            Playing = CanSeek = false;
            SelectedTags.Clear();
            Search = "";
        }
        Message = notice;
        StateHasChanged();
    });

    [JSInvokable]
    public Task SearchMetadataLoaded(Dictionary<string, MusicSearchMetadata> metadata) => InvokeAsync(() =>
    {
        if (Disposed)
            return;
        SearchMetadata = metadata;
        SelectedTags.IntersectWith(AvailableTags);
        StateHasChanged();
    });

    [JSInvokable]
    public Task FolderSaved(string? error) => InvokeAsync(() =>
    {
        if (Disposed)
            return;
        SavingFolder = false;
        FolderSaveError = error;
        StateHasChanged();
    });

    [JSInvokable]
    public Task PlaybackChanged(int index, bool playing, bool canSeek, string? error) => InvokeAsync(() =>
    {
        if (Disposed || index < 0 || index >= Queue.Count)
            return;
        ActiveIndex = index;
        Playing = playing;
        CanSeek = canSeek;
        if (error is not null)
            Message = error;
        StateHasChanged();
    });

    public async ValueTask DisposeAsync()
    {
        Disposed = true;
        if (Ready)
            await ReleasePlayer();
    }

    private async ValueTask ReleasePlayer()
    {
        try
        {
            if (player is not null)
            {
                await player.InvokeVoidAsync("dispose");
                await player.DisposeAsync();
            }
            if (module is not null)
                await module.DisposeAsync();
        }
        finally
        {
            callback?.Dispose();
        }
    }
}
