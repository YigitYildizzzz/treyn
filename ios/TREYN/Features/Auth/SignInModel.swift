import Foundation
import Observation

/// The state behind the sign-in screen.
///
/// Kept apart from the view so the rules are testable and so the view never has to reason
/// about what a failure means: by the time anything reaches it, an error is already a
/// sentence a traveller can act on.
@Observable
final class SignInModel {
    enum Step: Equatable { case email, code }

    private(set) var step: Step = .email
    private(set) var isWorking = false
    private(set) var errorMessage: String?

    var email = "" {
        didSet { if errorMessage != nil { errorMessage = nil } }
    }
    var code = "" {
        didSet { if errorMessage != nil { errorMessage = nil } }
    }

    /// A resend is refused locally until the server would accept it anyway, so the button
    /// is honest rather than optimistic.
    ///
    /// No `deinit` cancel: the countdown holds `self` weakly, so it ends by itself when
    /// the model goes away. A `deinit` cannot touch main-actor state anyway.
    private(set) var secondsUntilResend = 0
    private var resendTimer: Task<Void, Never>?

    /// When the current code was asked for.
    ///
    /// The server answers a wrong code and an expired one identically, on purpose: telling
    /// them apart would reveal whether an address has a sign-in in flight. The app has no
    /// such problem, because it is the one that asked. Knowing the time here turns a
    /// misleading "that code did not match" into "it expired, here is a new one".
    private var codeRequestedAt: Date?

    /// Matches CODE_TTL_MINUTES on the server. A minute of slack, so a code that is about
    /// to die is not reported as dead while it still works.
    private static let codeLifetime: TimeInterval = 15 * 60

    private let client: APIClient
    private let onSignedIn: (Session) -> Void

    init(client: APIClient = APIClient(), onSignedIn: @escaping (Session) -> Void) {
        self.client = client
        self.onSignedIn = onSignedIn
    }

    // MARK: Rules

    /// Deliberately loose. The real test of an address is whether the code arrives, and a
    /// clever regular expression mostly succeeds at rejecting valid addresses.
    var looksLikeEmail: Bool {
        let trimmed = email.trimmingCharacters(in: .whitespaces)
        guard let at = trimmed.firstIndex(of: "@"), at != trimmed.startIndex else { return false }
        let domain = trimmed[trimmed.index(after: at)...]
        return domain.contains(".") && !domain.hasSuffix(".") && !domain.hasPrefix(".")
    }

    var canSendEmail: Bool { looksLikeEmail && !isWorking }
    var canVerify: Bool { code.count == 6 && !isWorking }
    var canResend: Bool { secondsUntilResend == 0 && !isWorking }

    /// True once the code we asked for can no longer be alive on the server.
    private var codeHasExpired: Bool {
        guard let codeRequestedAt else { return false }
        return Date().timeIntervalSince(codeRequestedAt) > Self.codeLifetime
    }

    var resendLabel: String {
        secondsUntilResend > 0 ? "Resend in \(secondsUntilResend)s" : "Send it again"
    }

    // MARK: Actions

    func sendCode() async {
        guard canSendEmail else { return }
        isWorking = true
        errorMessage = nil
        defer { isWorking = false }

        do {
            try await client.requestSignInCode(email: email.trimmingCharacters(in: .whitespaces))
            step = .code
            codeRequestedAt = Date()
            startResendCountdown()
        } catch {
            errorMessage = signInMessage(for: error, step: .email)
        }
    }

    func verifyCode() async {
        guard canVerify else { return }
        isWorking = true
        errorMessage = nil
        defer { isWorking = false }

        do {
            let session = try await client.verifySignInCode(
                email: email.trimmingCharacters(in: .whitespaces), code: code)
            resendTimer?.cancel()
            onSignedIn(session)
        } catch {
            // The code is cleared so the next attempt starts from an empty field rather
            // than one the person has to select and delete first.
            code = ""
            errorMessage = signInMessage(for: error, step: .code)
        }
    }

    func backToEmail() {
        step = .email
        code = ""
        codeRequestedAt = nil
        errorMessage = nil
        resendTimer?.cancel()
        secondsUntilResend = 0
    }

    // MARK: Internals

    private func startResendCountdown() {
        resendTimer?.cancel()
        secondsUntilResend = 30
        resendTimer = Task { [weak self] in
            while let self, self.secondsUntilResend > 0 {
                try? await Task.sleep(for: .seconds(1))
                if Task.isCancelled { return }
                self.secondsUntilResend -= 1
            }
        }
    }

    /// Sign-in needs its own wording for a few cases the generic messages get wrong: a 401
    /// here is a mistyped code, not an expired session, and a 503 is our mail provider
    /// rather than anything the traveller did.
    private func signInMessage(for error: APIError, step: Step) -> String {
        switch error {
        case .unauthorized where step == .code && codeHasExpired:
            "That code has expired. Send a new one and we will email it straight away."
        case .unauthorized where step == .code:
            "That code did not match. Check the latest email, or send a new code."
        case .rateLimited:
            "Too many codes requested. Wait a few minutes and try again."
        case .server(503), .unexpected(503):
            "We cannot send email right now. This is on us, not you. Try again shortly."
        default:
            error.message
        }
    }
}
