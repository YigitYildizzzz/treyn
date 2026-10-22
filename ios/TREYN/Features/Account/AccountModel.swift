import Foundation
import Observation

/// The state behind the account screen.
///
/// Apart from the view because the screen has three actions that change something outside
/// the app — resetting an address, ending a session, deleting an account — and each of
/// them has a failure the person needs told about in words. A view that owns that logic
/// ends up with a spinner that never stops and no explanation.
@Observable
final class AccountModel {
    private(set) var account: AccountDTO?
    private(set) var isLoading = false
    private(set) var errorMessage: String?

    /// Set while one of the destructive actions is in flight, so the screen can disable
    /// the others rather than letting somebody delete an account mid sign-out.
    private(set) var busyAction: Action?

    enum Action: Equatable { case resetAddress, signOut, delete }

    /// Shown after a reset, because the whole point is that the address changed and the
    /// old one is now dead. A silent success looks like nothing happened.
    private(set) var addressJustReset = false

    private let session: AppSession

    init(session: AppSession) {
        self.session = session
    }

    func load(force: Bool = false) async {
        guard force || (account == nil && !isLoading) else { return }
        isLoading = true
        errorMessage = nil
        defer { isLoading = false }

        do {
            account = try await session.client.account()
            // A name given on another phone reaches this one here.
            if let name = account?.displayName, !name.isEmpty, name != session.session?.displayName {
                session.updateDisplayName(name)
            }
            if account?.termsAccepted == true, session.session?.termsAccepted != true {
                session.markTermsAccepted()
            } else if account?.termsAccepted == false {
                session.markTermsOutdated()
            }
        } catch {
            session.handleExpiry(error)
            errorMessage = error.message
        }
    }

    func resetImportAddress() async {
        guard busyAction == nil else { return }
        busyAction = .resetAddress
        errorMessage = nil
        defer { busyAction = nil }

        do {
            _ = try await session.client.resetImportAddress()
            // Reloaded rather than patched locally: the server is the authority on what
            // the address is, and a screen that believes its own optimistic guess is how
            // somebody forwards mail to an address that no longer exists.
            await load(force: true)
            addressJustReset = true
        } catch {
            session.handleExpiry(error)
            errorMessage = error.message
        }
    }

    /// The calendar feed's address, set up on first use. Nil if it could not be reached.
    func calendarLink(reset: Bool = false) async -> URL? {
        errorMessage = nil
        do throws(APIError) {
            let link = reset
                ? try await session.client.resetCalendar()
                : try await session.client.setUpCalendar()
            await load(force: true)
            return URL(string: link.url)
        } catch {
            session.handleExpiry(error)
            errorMessage = error.message
            return nil
        }
    }

    func signOut() async {
        guard busyAction == nil else { return }
        busyAction = .signOut
        defer { busyAction = nil }

        // The local session is cleared whatever the server says. A failed revoke is worth
        // reporting, but leaving somebody signed in on a device they asked to sign out of
        // is the worse outcome by a distance.
        try? await session.client.signOut()
        session.signOut()
    }

    func deleteAccount() async -> Bool {
        guard busyAction == nil else { return false }
        busyAction = .delete
        errorMessage = nil
        defer { busyAction = nil }

        do {
            try await session.client.deleteAccount()
            session.signOut()
            return true
        } catch {
            // Deliberately not signed out on failure: the account may still exist, and
            // showing the sign-in screen would suggest the deletion worked.
            errorMessage = error.message
            return false
        }
    }
}
