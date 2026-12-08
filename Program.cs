using McpAgentHub.Services;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using ModelContextProtocol.Server;

// MCP over stdio: stdout belongs to the protocol, so every log line must go to stderr.
// Never add Console.WriteLine / Console.Out usage to this project.
var builder = Host.CreateApplicationBuilder(args);

builder.Logging.ClearProviders();
builder.Logging.AddConsole(options => options.LogToStandardErrorThreshold = LogLevel.Trace);
builder.Logging.SetMinimumLevel(LogLevel.Information);

builder.Services.AddMcpServer()
    .WithStdioServerTransport()
    .WithToolsFromAssembly(typeof(McpAgentHub.Tools.AppTools).Assembly);

var app = builder.Build();

var logger = app.Services.GetRequiredService<ILoggerFactory>().CreateLogger("McpAgentHub");
logger.LogInformation("McpAgentHub ready. Queue file: {QueueFile}", QueueStore.DefaultQueuePath);

await app.RunAsync();
