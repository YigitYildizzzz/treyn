import Foundation
import Observation

/// Who is signed in, for the whole app.
///
/// One object owns the answer, so no screen has to reach into the Keychain and none of
/// them can disagree about it. It also owns the client: a token and the calls that carry
/// it belong together, and handing views a client they had to build themselves is how a
/// request ends up going out unauthenticated.
@Observable
final class AppSession {
    private(set) var session: Session?

    /// Restored from the Keychain on launch, so signing in survives a relaunch. A person
    /// who has to sign in every morning stops opening the app.
    init(session: Session? = SessionStore.load()) {
        self.session = session
    }

    var isSignedIn: Bool { session != nil }

    /// The account's own forwarding address, shown in the app so it can be copied.
    var importAddress: String? { session?.importAddress }

    /// A client that carries the current token, or an anonymous one before sign-in.
    var client: APIClient { APIClient(token: session?.token) }

    func signIn(_ session: Session) {
        self.session = session
        SessionStore.save(session)
    }

    /// Keeps a new name with the session, so the card and the first-run screen have it
    /// without asking the server again.
    func updateDisplayName(_ name: String) {
        guard var session else { return }
        session.displayName = name
        self.session = session
        SessionStore.save(session)
    }

    func markTermsAccepted() {
        guard var session else { return }
        session.termsAccepted = true
        self.session = session
        SessionStore.save(session)
    }

    /// The terms changed since they were accepted on this phone: the first screen asks again.
    func markTermsOutdated() {
        guard var session, session.termsAccepted != false else { return }
        session.termsAccepted = false
        self.session = session
        SessionStore.save(session)
    }

    /// Forgets the account on this device. The archive itself is untouched: signing out is
    /// not deleting, and the two must never be the same button.
    func signOut() {
        session = nil
        SessionStore.clear()
        ArchiveCache.clear()
        CardCache.clear()
        TripNotifications.clear()
    }

    /// Called when the server rejects the token. Treated as a sign-out rather than an
    /// error to show, because there is nothing the person can do about an expired session
    /// except sign in again.
    func handleExpiry(_ error: APIError) {
        if error == .unauthorized { signOut() }
    }
}
