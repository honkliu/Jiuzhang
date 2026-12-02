using KanKan.API.Domain.Mirror;
using KanKan.API.Hubs;
using KanKan.API.Repositories.Mirror;
using Microsoft.Extensions.Options;

namespace KanKan.API.Services.Mirror;

/// <summary>Registration of Mirror of Life (data access, services, realtime hub, map providers).</summary>
public static class MirrorServiceCollectionExtensions
{
    public static IServiceCollection AddMirrorOfLife(this IServiceCollection services, IConfiguration configuration)
    {
        MirrorBson.Register();
        services.AddScoped<MirrorDb>();
        services.AddScoped<MirrorAccess>();
        services.AddScoped<PlaceChatBridge>();
        services.AddScoped<MirrorService>();
        services.AddSingleton<MirrorWs>();
        services.AddSingleton<MirrorRateLimiter>();

        // Real geocoding and real map tiles. Both are configured under "MirrorOfLife" and both
        // degrade to "not configured" rather than failing, so the game still works without a key.
        var section = configuration.GetSection("MirrorOfLife");
        var placeSearchOptions = section.GetSection("PlaceSearch").Get<PlaceSearchOptions>() ?? new PlaceSearchOptions();
        var tileOptions = section.GetSection("Tiles").Get<MapTileOptions>() ?? new MapTileOptions();

        services.AddSingleton(placeSearchOptions);
        services.AddSingleton(tileOptions);

        services.AddHttpClient<IPlaceSearch, PlaceSearch>(client =>
        {
            client.Timeout = TimeSpan.FromSeconds(8);
        });
        services.AddHttpClient<MapTileService>(client =>
        {
            client.Timeout = TimeSpan.FromSeconds(8);
        });

        return services;
    }

    public static IEndpointRouteBuilder MapMirror(this IEndpointRouteBuilder app)
    {
        app.MapHub<MirrorHub>("/hub/mirror");
        return app;
    }
}