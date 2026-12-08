using System.Text.Json;
using McpAgentHub.Models;

namespace McpAgentHub.Services;

/// <summary>
/// The task queue, persisted as JSON under %APPDATA%\McpAgentHub\queue.json.
/// One shared instance, guarded by a lock, written atomically.
/// </summary>
public sealed class QueueStore
{
    private static readonly Lazy<QueueStore> LazyInstance = new(() => new QueueStore());

    private static readonly JsonSerializerOptions FileOptions = new()
    {
        WriteIndented = true,
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true
    };

    private readonly object _gate = new();
    private readonly string _filePath;
    private readonly QueueDocument _document;

    private QueueStore()
    {
        _filePath = DefaultQueuePath;

        var directory = Path.GetDirectoryName(_filePath);
        if (!string.IsNullOrEmpty(directory))
            Directory.CreateDirectory(directory);

        _document = Load();
    }

    public static QueueStore Shared => LazyInstance.Value;

    public static string DefaultQueuePath
    {
        get
        {
            // %APPDATA% on Windows. The fallbacks keep the path absolute on any machine.
            var root = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);

            if (string.IsNullOrWhiteSpace(root))
                root = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);

            if (string.IsNullOrWhiteSpace(root))
                root = AppContext.BaseDirectory;

            return Path.Combine(root, "McpAgentHub", "queue.json");
        }
    }

    public string FilePath => _filePath;

    public QueueItem Add(string task)
    {
        if (string.IsNullOrWhiteSpace(task))
            throw new ArgumentException("The task text is empty.");

        lock (_gate)
        {
            var item = new QueueItem
            {
                Id = $"T-{_document.NextNumber:D4}",
                Task = task.Trim(),
                Status = QueueStatus.Pending,
                CreatedAt = DateTimeOffset.Now
            };

            _document.NextNumber++;
            _document.Items.Add(item);
            Save();
            return item;
        }
    }

    public QueueItem? Next()
    {
        lock (_gate)
        {
            var item = _document.Items.FirstOrDefault(candidate => candidate.Status == QueueStatus.Pending);
            if (item is null) return null;

            item.Status = QueueStatus.InProgress;
            item.StartedAt = DateTimeOffset.Now;
            Save();
            return item;
        }
    }

    public (QueueItem? Completed, QueueItem? Next, string? Error) Complete(string id, string? result)
    {
        lock (_gate)
        {
            var item = _document.Items.FirstOrDefault(candidate =>
                string.Equals(candidate.Id, id?.Trim(), StringComparison.OrdinalIgnoreCase));

            if (item is null)
                return (null, null, $"No queue item with id '{id}'. Call queue_list to see the ids.");

            if (item.Status == QueueStatus.Done)
                return (item, FirstPending(), $"Item {item.Id} was already marked done.");

            item.Status = QueueStatus.Done;
            item.Result = result;
            item.CompletedAt = DateTimeOffset.Now;
            Save();

            return (item, FirstPending(), null);
        }
    }

    public QueueSnapshot Snapshot()
    {
        lock (_gate)
        {
            return new QueueSnapshot(
                _filePath,
                _document.Items.Count,
                _document.Items.Count(item => item.Status == QueueStatus.Pending),
                _document.Items.Count(item => item.Status == QueueStatus.InProgress),
                _document.Items.Count(item => item.Status == QueueStatus.Done),
                _document.Items.ToList());
        }
    }

    private QueueItem? FirstPending() =>
        _document.Items.FirstOrDefault(candidate => candidate.Status == QueueStatus.Pending);

    private QueueDocument Load()
    {
        try
        {
            if (!File.Exists(_filePath)) return new QueueDocument();

            var json = File.ReadAllText(_filePath);
            if (string.IsNullOrWhiteSpace(json)) return new QueueDocument();

            var document = JsonSerializer.Deserialize<QueueDocument>(json, FileOptions);
            if (document is null) return new QueueDocument();

            if (document.Items is null) document.Items = new List<QueueItem>();
            if (document.NextNumber < 1) document.NextNumber = document.Items.Count + 1;

            return document;
        }
        catch (JsonException)
        {
            // Keep the broken file for inspection and start a clean queue instead of crashing.
            var backupPath = $"{_filePath}.corrupt-{DateTime.Now:yyyyMMdd-HHmmss}.json";

            try
            {
                File.Move(_filePath, backupPath, overwrite: true);
            }
            catch
            {
                // Nothing else to do; a fresh queue is still usable.
            }

            return new QueueDocument();
        }
    }

    private void Save()
    {
        var tempPath = _filePath + ".tmp";
        File.WriteAllText(tempPath, JsonSerializer.Serialize(_document, FileOptions));
        File.Move(tempPath, _filePath, overwrite: true);
    }
}
