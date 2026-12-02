using KanKan.API.Domain;
using KanKan.API.Domain.Mirror;
using KanKan.API.Models.Entities.Mirror;
using KanKan.API.Repositories.Interfaces;

namespace KanKan.API.Services.Mirror;

/// <summary>
/// The only place that decides who may see what. Mirrors are multi-user reads, so every controller
/// question ("may this viewer see / enter / read the memory of this place?") comes through here.
/// Friendship means an accepted KanKan contact in both directions, which also honours the existing
/// <see cref="DomainRules"/> isolation configured for the deployment.
/// </summary>
public sealed class MirrorAccess(IContactRepository contacts, IUserRepository users)
{
    /// <summary>Symmetric accepted-contact check, used for every cross-user rule.</summary>
    public async Task<bool> AreFriendsAsync(string a, string b)
    {
        if (string.IsNullOrEmpty(a) || string.IsNullOrEmpty(b) || a == b) return false;

        // Isolation is configured by email domain; contact ids are user ids, so resolve the domains.
        var userA = await users.GetByIdAsync(a);
        var userB = await users.GetByIdAsync(b);
        if (userA == null || userB == null) return false;
        if (!DomainRules.CanAccess(DomainRules.GetDomain(userA.Email), DomainRules.GetDomain(userB.Email))) return false;

        var forward = await contacts.GetByUserAndContactAsync(a, b);
        if (forward is not { Status: "accepted" }) return false;
        var backward = await contacts.GetByUserAndContactAsync(b, a);
        return backward is { Status: "accepted" };
    }

    /// <summary>Whether <paramref name="viewer"/> may see the place at all (its marker, name, address).</summary>
    public async Task<PlaceAccess> AccessAsync(string viewerUserId, Place place)
    {
        if (place.OwnerUserId == viewerUserId) return PlaceAccess.Owner;
        if (place.IsDeleted) return PlaceAccess.None;
        if (place.Visibility == PlaceVisibilities.Private) return PlaceAccess.None;
        return await AreFriendsAsync(viewerUserId, place.OwnerUserId) ? PlaceAccess.Viewer : PlaceAccess.None;
    }

    /// <summary>Public places are visible by name to anyone; entering still needs a friendship.</summary>
    public async Task<bool> CanSeeMarkerAsync(string viewerUserId, Place place) =>
        await AccessAsync(viewerUserId, place) != PlaceAccess.None
        || (place.Visibility == PlaceVisibilities.Public && !place.IsDeleted && place.OwnerUserId != viewerUserId);

    public async Task<bool> CanEnterAsync(string viewerUserId, Place place) =>
        await AccessAsync(viewerUserId, place) != PlaceAccess.None;

    /// <summary>The memory feed is the place's private layer; private places hide it from friends.</summary>
    public async Task<bool> CanReadMemoryAsync(string viewerUserId, Place place) =>
        await AccessAsync(viewerUserId, place) != PlaceAccess.None;

    /// <summary>A room conversation is shared only by the two people who held it.</summary>
    public static bool CanReadRoom(PlaceMessage message, string viewerUserId) =>
        message.SenderUserId == viewerUserId || message.RecipientUserId == viewerUserId;
}