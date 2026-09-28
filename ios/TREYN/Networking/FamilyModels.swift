import Foundation

/// A family sharing one 777, as the person looking at it is allowed to see it.
///
/// Only the plan is shared. An owner sees who is in the family; a member sees whose it is.
/// Nobody sees anybody else's trips, so nothing here is about travel.
nonisolated struct FamilyDTO: Decodable, Sendable, Equatable {
    /// "owner", "member" or "none".
    let role: String
    /// False when the owner's 777 has ended: the family still exists, and shares nothing.
    let active: Bool
    /// Whether this person can invite: 777 of their own, and nobody else's member.
    let canInvite: Bool
    let seats: Int
    let seatsLeft: Int
    /// For a member: whose family this is.
    let owner: FamilyOwnerDTO?
    let members: [FamilyMemberDTO]
    let invites: [FamilyInviteDTO]

    var isMember: Bool { role == "member" }
    /// Somebody who shares, or can: the owner's screen, even before anybody has joined.
    var isOwner: Bool { role == "owner" || canInvite }
}

nonisolated struct FamilyOwnerDTO: Decodable, Sendable, Equatable {
    let name: String?
    let email: String

    var presentedName: String {
        if let name, !name.isEmpty { return name }
        return String(email.prefix(while: { $0 != "@" }))
    }
}

nonisolated struct FamilyMemberDTO: Decodable, Sendable, Equatable, Identifiable {
    let id: String
    let name: String?
    let email: String
    let joinedAt: Date

    var presentedName: String {
        if let name, !name.isEmpty { return name }
        return String(email.prefix(while: { $0 != "@" }))
    }
}

nonisolated struct FamilyInviteDTO: Decodable, Sendable, Equatable, Identifiable {
    let code: String
    let expiresAt: Date

    var id: String { code }

    /// "K7Q2 M9XD": eight characters are easier to read out in two fours.
    var displayCode: String {
        code.count == 8 ? "\(code.prefix(4)) \(code.suffix(4))" : code
    }
}

/// A family request the server may turn down for a reason the person can act on.
enum FamilyOutcome<Value> {
    case done(Value)
    /// The server's code — "family_full", "invite_expired" — for `FamilyRefusal.message`.
    case refused(String)
}

/// Every refusal in words, and what to do about it.
enum FamilyRefusal {
    static func message(_ code: String) -> String {
        switch code {
        case "not_eligible":
            String(localized: "Sharing needs 777 of your own.")
        case "family_full":
            String(localized: "All five seats are taken. Withdraw an invitation or remove somebody first.")
        case "invite_not_found", "not_found":
            String(localized: "That code doesn't match an invitation. Check it and try again.")
        case "invite_used":
            String(localized: "That invitation has already been used. Ask for a new one.")
        case "invite_expired":
            String(localized: "That invitation has expired. Ask for a new one.")
        case "own_invite":
            String(localized: "That's your own invitation. Send it to the person you want to add.")
        case "family_inactive":
            String(localized: "That family's 777 isn't active at the moment, so there's nothing to join.")
        case "already_in_family":
            String(localized: "You're already in a family. Leave it first to join another.")
        case "owns_family":
            String(localized: "You're sharing your own 777. Remove everyone and withdraw your invitations first.")
        case "has_own_777":
            String(localized: "You have 777 of your own, so joining a family wouldn't change anything.")
        default:
            String(localized: "That didn't work. Try again in a moment.")
        }
    }
}
