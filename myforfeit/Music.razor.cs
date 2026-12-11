using System.Globalization;
using Microsoft.AspNetCore.Components;
using Microsoft.AspNetCore.Components.Web;
using Microsoft.JSInterop;

namespace myforfeit;

public partial class Music
{
    private const string Apple = "apple";
    private const string Files = "files";
    private static readonly double[] Speeds = [1, 1.1, 1.25, 1.5, 1.75, 2];
    private static readonly StringComparer TagComparer = StringComparer.OrdinalIgnoreCase;

    private ElementReference audio, filePicker, tagInput;
    private IJSObjectReference? module, player;
    private DotNetObjectReference<Music>? callback;
    private Dictionary<string, string[]> Tags = [];
    private List<MusicTrack> AppleSongs = [], FileSongs = [];
    private List<MusicTrack> Queue = [];
    private string Source = Apple, SelectedTag = "", Search = "", TagDraft = "", EditingTitle = "";
    private string? EditingId, ActiveSource, Message, AppleNotice;
    private int? RequestedCount = 5;
    private int ActiveIndex = -1;
    private double Rate = 1;
    private bool Ready, AppleReady, AppleLoaded, Busy, Playing, FocusEditor, Disposed;

    private List<MusicTrack> Library => Source == Apple ? AppleSongs : FileSongs;
    private List<MusicTrack> VisibleSongs => Library.Where(song =>
        song.Title.Contains(Search.Trim(), StringComparison.OrdinalIgnoreCase) ||
        song.Artist.Contains(Search.Trim(), StringComparison.OrdinalIgnoreCase)).ToList();
    private IEnumerable<string> AvailableTags => Library.SelectMany(TagsFor).Distinct(TagComparer).OrderBy(tag => tag, TagComparer);
    private IEnumerable<MusicTrack> EligibleSongs => Library.Where(song =>
        SelectedTag.Length == 0 || TagsFor(song).Contains(SelectedTag, TagComparer));
    private int EligibleCount => EligibleSongs.Count();
    private MusicTrack? CurrentTrack => ActiveIndex >= 0 && ActiveIndex < Queue.Count ? Queue[ActiveIndex] : null;
    private bool LocalPlaying => ActiveSource == Files;
    private string RateValue => FormatRate(Rate);
    private static string FormatRate(double rate) => rate.ToString("0.##", CultureInfo.InvariantCulture);
    private string[] TagsFor(MusicTrack song) => Tags.GetValueOrDefault(song.Id) ?? [];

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
            player = await module.InvokeAsync<IJSObjectReference>("createPlayer", audio, filePicker, callback, Rate);
            if (Disposed)
            {
                await ReleasePlayer();
                return;
            }
            Ready = true;
            var token = Configuration["AppleMusic:DeveloperToken"]?.Trim();
            AppleNotice = string.IsNullOrEmpty(token)
                ? "Apple Music needs a MusicKit developer token. You can play MP3 files now."
                : "Loading Apple Music…";
            StateHasChanged();
            if (!string.IsNullOrEmpty(token))
            {
                try
                {
                    await player.InvokeVoidAsync("prepareApple", token);
                    AppleReady = true;
                    AppleNotice = null;
                }
                catch (JSException ex)
                {
                    AppleNotice = ErrorText(ex);
                }
            }
        }
        catch (JSException)
        {
            Message = "Couldn’t initialize the music player. Reload the page to try again.";
        }
        if (!Disposed)
            StateHasChanged();
    }

    private async Task LoadApple() => await Run(async () =>
    {
        AppleSongs = await player!.InvokeAsync<List<MusicTrack>>("loadApple");
        AppleLoaded = true;
        if (!AvailableTags.Contains(SelectedTag, TagComparer))
            SelectedTag = "";
        Message = AppleSongs.Count == 0 ? "Your Apple Music library has no songs." : null;
    });

    private void SwitchSource(string source)
    {
        Source = source;
        SelectedTag = Search = "";
        Message = null;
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
        ActiveSource = Source;
        Playing = false;
        await player!.InvokeVoidAsync("start", Source, tracks.Select(track => track.Id).ToArray());
    });

    private Task Toggle() => Run(() => player!.InvokeVoidAsync("toggle").AsTask());
    private Task Move(int offset) => Run(() => player!.InvokeVoidAsync("move", offset).AsTask());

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
        TagDraft = string.Join(", ", TagsFor(song));
        FocusEditor = true;
    }

    private async Task SaveTags()
    {
        if (EditingId is not string id)
            return;
        await Run(async () =>
        {
            var values = TagDraft.Split(',', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries)
                .Distinct(TagComparer).ToArray();
            var updated = new Dictionary<string, string[]>(Tags);
            if (values.Length == 0)
                updated.Remove(id);
            else
                updated[id] = values;
            await Storage.SetItemAsync("music.tags", updated);
            Tags = updated;
            SelectedTag = AvailableTags.FirstOrDefault(tag => TagComparer.Equals(tag, SelectedTag)) ?? "";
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
    public Task FilesAdded(List<MusicTrack> tracks, string? notice) => InvokeAsync(() =>
    {
        if (Disposed)
            return;
        FileSongs = tracks;
        Message = notice;
        StateHasChanged();
    });

    [JSInvokable]
    public Task PlaybackChanged(string source, int index, bool playing, string? error) => InvokeAsync(() =>
    {
        if (Disposed || ActiveSource != source)
            return;
        if (index >= 0 && index < Queue.Count)
            ActiveIndex = index;
        Playing = playing;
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
