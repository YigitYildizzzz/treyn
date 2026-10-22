import Foundation

/// The HTTP client.
///
/// Everything the app knows about the server goes through here, so there is exactly one
/// place that decides what a failure means. The screens receive `APIError`, never a raw
/// `URLError`, because "the request failed" is not something a traveller can act on and
/// "you are offline" is.
nonisolated struct APIClient: Sendable {
    let baseURL: URL
    let token: String?
    let session: URLSession

    init(baseURL: URL = APIConfiguration.baseURL,
         token: String? = nil,
         session: URLSession = .shared) {
        self.baseURL = baseURL
        self.token = token
        self.session = session
    }

    // MARK: Endpoints

    func journeys() async throws(APIError) -> [JourneySummaryDTO] {
        // The currency travels with the request so trip totals come back already in the
        // money this person thinks in, rather than in euro to be converted on the phone.
        let list: JourneyListDTO = try await get("v1/journeys?currency=\(DisplayCurrency.current)")
        return list.items
    }

    func journey(id: String) async throws(APIError) -> JourneyDetailDTO {
        try await get("v1/journeys/\(id)")
    }

    /// Recent imports, newest first, with the month's allowance.
    ///
    /// Fetching this is also what reads anything held back for want of allowance, once
    /// there is some — the server does that before it answers.
    func imports() async throws(APIError) -> ImportListDTO {
        try await get("v1/imports")
    }

    /// Agree to a draft. The server turns it into records and, if needed, a journey.
    @discardableResult
    func confirmImport(
        id: String,
        records: [ConfirmRecord],
        journeyTitle: String?,
        total: ConfirmTotal? = nil,
    ) async throws(APIError) -> ConfirmImportResponse {
        try await postEncodable(
            "v1/imports/\(id)/confirm",
            body: ConfirmImportBody(
                records: records, journeyTitle: journeyTitle, total: total,
            ),
        )
    }

    /// Set up the calendar feed, or get the one already set up. Plus.
    func setUpCalendar() async throws(APIError) -> CalendarLinkDTO {
        struct Empty: Encodable {}
        return try await postEncodable("v1/account/calendar", body: Empty())
    }

    /// A new calendar address; the old one stops updating.
    func resetCalendar() async throws(APIError) -> CalendarLinkDTO {
        struct Empty: Encodable {}
        return try await postEncodable("v1/account/calendar/reset", body: Empty())
    }

    /// Add a record typed in by hand.
    ///
    /// A refusal comes back as an outcome carrying the server's reason rather than as an
    /// error: "arrives before it departs" is something the person fixes on the form, and
    /// the form has to know which thing to say.
    func addRecord(_ body: ManualRecordBody) async throws(APIError) -> AddRecordOutcome {
        var request = URLRequest(url: baseURL.appending(path: "v1/records"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.timeoutInterval = 25
        if let token { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        request.httpBody = try? JSONEncoder().encode(body)

        let (status, data) = try await exchange(request)
        if status == 422 {
            struct Refusal: Decodable { let error: String; let conflict: OverlapDTO? }
            let refusal = try? JSONDecoder().decode(Refusal.self, from: data)
            if refusal?.error == "overlaps", let other = refusal?.conflict { return .overlaps(other) }
            return .refused(refusal?.error ?? "unusable_record")
        }
        try requireSuccess(status)

        let response: AddRecordResponse
        do {
            response = try APIDecoding.decoder.decode(AddRecordResponse.self, from: data)
        } catch {
            throw .malformed(String(describing: error))
        }
        return response.outcome == "already_in_archive"
            ? .alreadyInArchive(journeyId: response.journeyId)
            : .created(journeyId: response.journeyId)
    }

    /// Places matching what was typed: airports for a flight, cities for anything else —
    /// and, given a train, bus or ferry, that mode's stations and ports.
    func searchPlaces(_ query: String, airports: Bool, stationsFor mode: TransportMode? = nil) async throws(APIError) -> [PlaceSuggestionDTO] {
        var components = URLComponents()
        components.queryItems = [
            URLQueryItem(name: "q", value: query),
            URLQueryItem(name: "kind", value: airports ? "airport" : "city"),
        ]
        if let mode, mode == .train || mode == .bus || mode == .ferry {
            components.queryItems?.append(URLQueryItem(name: "mode", value: mode.rawValue))
        }
        let list: PlaceSuggestionList = try await get("v1/places?\(components.percentEncodedQuery ?? "")")
        return list.items
    }

    /// A flight by its number and day: nil when nobody knows it.
    func lookUpFlight(_ number: String, on day: String) async throws(APIError) -> FlightLookupDTO? {
        var components = URLComponents()
        components.queryItems = [URLQueryItem(name: "number", value: number), URLQueryItem(name: "date", value: day)]
        do {
            return try await get("v1/flights/lookup?\(components.percentEncodedQuery ?? "")") as FlightLookupDTO
        } catch .notFound {
            return nil
        }
    }

    /// An aircraft by its registration: what it is, the person's flights on it, its last week.
    func aircraft(_ registration: String) async throws(APIError) -> AircraftDTO {
        let path = registration.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? registration
        return try await get("v1/flights/aircraft/\(path)")
    }

    /// Reachability, and the only call that is meaningful without a token.
    func health() async throws(APIError) -> Bool {
        struct Health: Decodable { let ok: Bool }
        let health: Health = try await get("health")
        return health.ok
    }

    // MARK: Sign in

    /// Ask the server to email a code. Answers the same way whether or not the address
    /// has an account, so nothing here can be used to discover who is a member.
    // MARK: Editing records

    /// Send only what changed.
    ///
    /// A partial update rather than the whole record: sending every field back would let a
    /// screen that loaded stale data quietly overwrite a correction made somewhere else,
    /// and it would make every save look like an edit of everything.
    /// An edit to a leg. Moving it on top of another leg comes back as an outcome naming
    /// that leg, not as an error: the form has to say which one.
    func editSegment(id: String, _ edit: SegmentEditBody) async throws(APIError) -> SegmentEditOutcome {
        var request = URLRequest(url: baseURL.appending(path: "v1/records/segments/\(id)"))
        request.httpMethod = "PATCH"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let token { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        request.httpBody = try? JSONEncoder().encode(edit)

        let (status, data) = try await exchange(request)
        if status == 422 {
            struct Refusal: Decodable { let error: String; let conflict: OverlapDTO? }
            if let refusal = try? JSONDecoder().decode(Refusal.self, from: data),
               refusal.error == "overlaps", let other = refusal.conflict {
                return .overlaps(other)
            }
        }
        try requireSuccess(status)
        return .saved
    }

    func editStay(id: String, _ edit: StayEditBody) async throws(APIError) -> RecordEditResponse {
        try await patch("v1/records/stays/\(id)", body: edit)
    }

    func deleteSegment(id: String) async throws(APIError) -> RecordDeleteResponse {
        try await delete("v1/records/segments/\(id)")
    }

    func deleteStay(id: String) async throws(APIError) -> RecordDeleteResponse {
        try await delete("v1/records/stays/\(id)")
    }

    // MARK: Plans

    /// Forward Apple's signed transaction for the server to verify and bind to this account.
    ///
    /// The server checks Apple's signature itself; nothing here decides what anybody is
    /// entitled to. A transaction already claimed by another account is refused, which is
    /// what stops one receipt being replayed across accounts.
    func verifyPurchase(signedTransaction: String) async throws(APIError) -> PurchaseVerified {
        struct Body: Encodable, Sendable { let signedTransaction: String }
        return try await postEncodable("v1/billing/verify", body: Body(signedTransaction: signedTransaction))
    }

    /// The signed pass file for Apple Wallet.
    func walletPass() async throws(APIError) -> Data {
        var request = URLRequest(url: url(for: "v1/wallet/apple"))
        request.httpMethod = "POST"
        request.setValue("application/vnd.apple.pkpass", forHTTPHeaderField: "Accept")
        if let token { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        return try await sendForData(request)
    }

    // MARK: Spending

    /// A year added up. Plus only — a free account gets `.paymentRequired`, which the app
    /// answers by offering the plan rather than by showing an error.
    func spending(year: Int) async throws(APIError) -> YearSpendDTO {
        try await get("v1/spending/\(year)?currency=\(DisplayCurrency.current)")
    }

    // MARK: Missing legs

    /// How the trip was. The whole review each time; all of it empty takes it back.
    func saveReview(journeyId: String, _ body: TripReviewBody) async throws(APIError) -> TripReviewDTO {
        try await put("v1/journeys/\(journeyId)/review", body: body)
    }

    /// "Don't add this": the booking leaves the waiting list. `refunded` says whether the
    /// month's unit came back, which it does for a draft we could not finish reading.
    func discardImport(id: String) async throws(APIError) -> DiscardImportResponse {
        struct Empty: Encodable, Sendable {}
        return try await postEncodable("v1/imports/\(id)/discard", body: Empty())
    }

    // MARK: Same trip?

    func mergeSuggestions() async throws(APIError) -> MergeSuggestionsResponse {
        try await get("v1/journeys/merges")
    }

    func mergeJourneys(keep: String, other: String) async throws(APIError) {
        struct Body: Encodable, Sendable { let other: String }
        struct Ack: Decodable { let merged: Bool }
        let _: Ack = try await postEncodable("v1/journeys/\(keep)/merge", body: Body(other: other))
    }

    func keepJourneysApart(first: String, second: String) async throws(APIError) {
        struct Body: Encodable, Sendable { let first: String; let second: String }
        struct Ack: Decodable { let dismissed: Bool }
        let _: Ack = try await postEncodable("v1/journeys/merges/dismiss", body: Body(first: first, second: second))
    }

    func gaps(journeyId: String) async throws(APIError) -> GapsResponse {
        try await get("v1/journeys/\(journeyId)/gaps")
    }

    func fillGap(journeyId: String, _ body: FillGapBody) async throws(APIError) {
        struct Ack: Decodable { let ok: Bool }
        let _: Ack = try await postEncodable("v1/journeys/\(journeyId)/gaps/fill", body: body)
    }

    // MARK: What it cost

    func setPayment(
        recordId: String, isStay: Bool, _ body: PaymentBody,
    ) async throws(APIError) -> PaymentResponse {
        let kind = isStay ? "stays" : "segments"
        return try await put("v1/records/\(kind)/\(recordId)/payment", body: body)
    }

    func clearPayment(recordId: String, isStay: Bool) async throws(APIError) {
        struct Ack: Decodable { let ok: Bool }
        let kind = isStay ? "stays" : "segments"
        let _: Ack = try await delete("v1/records/\(kind)/\(recordId)/payment")
    }

    // MARK: Account

    func account() async throws(APIError) -> AccountDTO {
        try await get("v1/account")
    }

    /// The whole archive as a file on disk, ready to hand to a share sheet.
    ///
    /// Downloaded here rather than opened as a link, because a link would have to carry
    /// the session token in its query string — and a token in a URL ends up in browser
    /// history, in server logs and in referrer headers. Over a header it goes nowhere
    /// except this one request.
    func exportArchive() async throws(APIError) -> URL {
        let data = try await getData("v1/account/export")
        let name = "treyn-archive-\(Fmt.isoDay(.now)).json"
        let url = FileManager.default.temporaryDirectory.appending(path: name)
        do {
            try data.write(to: url, options: .atomic)
        } catch {
            throw APIError.unexpected(status: 0)
        }
        return url
    }

    func resetImportAddress() async throws(APIError) -> ImportAddressDTO {
        struct Empty: Encodable, Sendable {}
        return try await postEncodable("v1/account/import-address/reset", body: Empty())
    }

    /// Ends this session on this device only. Another device stays signed in, because
    /// signing out of a phone is not a security event on an iPad.
    func signOut() async throws(APIError) {
        struct Ack: Decodable { let ok: Bool }
        struct Empty: Encodable, Sendable {}
        let _: Ack = try await postEncodable("v1/account/sign-out", body: Empty())
    }

    func deleteAccount() async throws(APIError) {
        struct Ack: Decodable { let ok: Bool }
        struct Empty: Encodable, Sendable {}
        let _: Ack = try await postEncodable("v1/account/delete", body: Empty())
    }

    // MARK: Invitations

    func referralSummary() async throws(APIError) -> ReferralSummary {
        try await get("v1/referrals")
    }

    /// Attach an invite code to this account. Only ever accepted before the account has
    /// archived anything, which the server enforces — an invite entered afterwards is
    /// somebody claiming credit for a user they did not bring.
    func claimInvite(code: String) async throws(APIError) -> ClaimInviteResponse {
        let (status, data) = try await exchange(
            jsonRequest("v1/referrals/claim", method: "POST", body: ["code": code]))
        // A refusal is an answer with a reason — an unknown code, your own code, too late —
        // and each one is something the person can act on.
        if status == 404 || status == 409,
           let refusal = try? APIDecoding.decoder.decode(ClaimInviteResponse.self, from: data) {
            return refusal
        }
        try requireSuccess(status)
        do {
            return try APIDecoding.decoder.decode(ClaimInviteResponse.self, from: data)
        } catch {
            throw .malformed(String(describing: error))
        }
    }

    // MARK: Reading with AI

    /// Give or withdraw permission to have bookings read by the AI provider.
    func setAIConsent(granted: Bool) async throws(APIError) -> AIConsentDTO {
        struct Body: Encodable, Sendable { let granted: Bool }
        return try await postEncodable("v1/account/ai-consent", body: Body(granted: granted))
    }

    /// Accepts the Terms of Use and the Privacy Policy as they stand: the server names the
    /// version, because the pages just opened are the live ones.
    func acceptTerms() async throws(APIError) {
        struct Empty: Encodable, Sendable {}
        struct Accepted: Decodable { let termsAccepted: Bool }
        let _: Accepted = try await postEncodable("v1/account/terms", body: Empty())
    }

    /// The name on the card, with the phone's language: the server prints the Wallet pass in
    /// capitals by it, as `Fmt.printedName` does the app's card.
    func setDisplayName(_ name: String) async throws(APIError) -> DisplayNameDTO {
        struct Body: Encodable, Sendable { let displayName: String; let locale: String? }
        let locale = Fmt.personLanguage
        return try await postEncodable("v1/account/name", body: Body(displayName: name, locale: locale))
    }

    // MARK: Family

    func family() async throws(APIError) -> FamilyDTO {
        try await get("v1/family")
    }

    /// A new single-use invitation. Refused when the family is full, or when this person
    /// has no 777 of their own to share.
    func createFamilyInvite() async throws(APIError) -> FamilyOutcome<FamilyInviteDTO> {
        try await refusable(jsonRequest("v1/family/invites", method: "POST", body: [String: String]()))
    }

    func cancelFamilyInvite(code: String) async throws(APIError) {
        struct Ack: Decodable { let ok: Bool }
        let _: Ack = try await delete("v1/family/invites/\(code)")
    }

    /// Join the family an invitation belongs to. Answered with the family as a member sees it.
    func joinFamily(code: String) async throws(APIError) -> FamilyOutcome<FamilyDTO> {
        try await refusable(jsonRequest("v1/family/join", method: "POST", body: ["code": code]))
    }

    func leaveFamily() async throws(APIError) {
        struct Ack: Decodable { let ok: Bool }
        struct Empty: Encodable, Sendable {}
        let _: Ack = try await postEncodable("v1/family/leave", body: Empty())
    }

    func removeFamilyMember(id: String) async throws(APIError) {
        struct Ack: Decodable { let ok: Bool }
        let _: Ack = try await delete("v1/family/members/\(id)")
    }

    func requestSignInCode(email: String) async throws(APIError) {
        struct Ack: Decodable { let ok: Bool }
        let _: Ack = try await post("v1/auth/request", body: ["email": email])
    }

    /// Exchange the emailed code for a session. The first success also creates the account.
    func verifySignInCode(email: String, code: String) async throws(APIError) -> Session {
        let response: SignInResponse = try await post(
            "v1/auth/verify", body: ["email": email, "code": code])
        return Session(
            token: response.token,
            userId: response.user.id,
            email: response.user.email,
            displayName: response.user.displayName,
            importAddress: response.user.importAddress,
            termsAccepted: response.user.termsAccepted,
        )
    }

    // MARK: Transport

    private func post<T: Decodable>(
        _ path: String,
        body: [String: String],
    ) async throws(APIError) -> T {
        var request = URLRequest(url: baseURL.appending(path: path))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.timeoutInterval = 20
        if let token {
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }
        request.httpBody = try? JSONEncoder().encode(body)
        return try await send(request)
    }

    /// POST of anything Encodable, for bodies that are not a flat string map.
    private func postEncodable<B: Encodable, T: Decodable>(
        _ path: String,
        body: B,
    ) async throws(APIError) -> T {
        var request = URLRequest(url: baseURL.appending(path: path))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.timeoutInterval = 25
        if let token {
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }
        request.httpBody = try? JSONEncoder().encode(body)
        return try await send(request)
    }

    private func patch<B: Encodable, T: Decodable>(
        _ path: String,
        body: B,
    ) async throws(APIError) -> T {
        var request = URLRequest(url: baseURL.appending(path: path))
        request.httpMethod = "PATCH"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let token { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        request.httpBody = try? JSONEncoder().encode(body)
        return try await send(request)
    }

    private func put<B: Encodable, T: Decodable>(
        _ path: String,
        body: B,
    ) async throws(APIError) -> T {
        var request = URLRequest(url: baseURL.appending(path: path))
        request.httpMethod = "PUT"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let token { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        request.httpBody = try? JSONEncoder().encode(body)
        return try await send(request)
    }

    private func delete<T: Decodable>(_ path: String) async throws(APIError) -> T {
        var request = URLRequest(url: baseURL.appending(path: path))
        request.httpMethod = "DELETE"
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let token { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        return try await send(request)
    }

    private func jsonRequest(_ path: String, method: String, body: [String: String]) -> URLRequest {
        var request = URLRequest(url: baseURL.appending(path: path))
        request.httpMethod = method
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.timeoutInterval = 20
        if let token { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        request.httpBody = try? JSONEncoder().encode(body)
        return request
    }

    /// A request whose refusals are answers, not failures: "that invitation has expired"
    /// is something to tell the person, where a dropped connection is something to retry.
    private func refusable<T: Decodable>(_ request: URLRequest) async throws(APIError) -> FamilyOutcome<T> {
        let (status, data) = try await exchange(request)
        if [402, 404, 409, 410].contains(status),
           let refusal = try? JSONDecoder().decode(RefusalBody.self, from: data) {
            return .refused(refusal.error)
        }
        try requireSuccess(status)
        do {
            return .done(try APIDecoding.decoder.decode(T.self, from: data))
        } catch {
            throw .malformed(String(describing: error))
        }
    }

    /// Bytes rather than a decoded body, for responses that are files.
    private func getData(_ path: String) async throws(APIError) -> Data {
        var request = URLRequest(url: baseURL.appending(path: path))
        request.httpMethod = "GET"
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let token { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        return try await sendForData(request)
    }

    /// A URL for a path that may carry a query.
    ///
    /// `appending(path:)` percent-encodes a `?`, so "v1/journeys?currency=TRY" became a
    /// request for a resource literally named "journeys?currency=TRY" — a 404 that looked
    /// like the server had lost the route. The path and the query are joined separately.
    private func url(for path: String) -> URL {
        guard let mark = path.firstIndex(of: "?") else { return baseURL.appending(path: path) }
        let route = baseURL.appending(path: String(path[..<mark]))
        var components = URLComponents(url: route, resolvingAgainstBaseURL: false)
        components?.percentEncodedQuery = String(path[path.index(after: mark)...])
        return components?.url ?? route
    }

    private func get<T: Decodable>(_ path: String) async throws(APIError) -> T {
        var request = URLRequest(url: url(for: path))
        request.httpMethod = "GET"
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.timeoutInterval = 15
        if let token {
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }
        return try await send(request)
    }

    /// One place decides what a status code and a decode failure mean, so GET and POST
    /// cannot drift into disagreeing about it.
    /// Everything a response has to survive before anybody looks at its body.
    ///
    /// Shared by the decoding path and the file path so a status code can never mean one
    /// thing for JSON and another for a download.
    private func sendForData(_ request: URLRequest) async throws(APIError) -> Data {
        let (status, data) = try await exchange(request)
        try requireSuccess(status)
        return data
    }

    /// The round trip alone, before any status is judged.
    private func exchange(_ request: URLRequest) async throws(APIError) -> (Int, Data) {
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: request)
        } catch let error as URLError {
            throw APIError(urlError: error)
        } catch is CancellationError {
            throw .cancelled
        } catch {
            throw .transport(error.localizedDescription)
        }

        guard let http = response as? HTTPURLResponse else {
            throw .transport("The server replied with something that was not HTTP.")
        }
        return (http.statusCode, data)
    }

    private func requireSuccess(_ status: Int) throws(APIError) {
        switch status {
        case 200...299:
            return
        case 401:
            throw .unauthorized
        case 404:
            throw .notFound
        case 402:
            throw .paymentRequired
        case 429:
            throw .rateLimited
        case 500...599:
            throw .server(status: status)
        default:
            throw .unexpected(status: status)
        }
    }

    private func send<T: Decodable>(_ request: URLRequest) async throws(APIError) -> T {
        let data = try await sendForData(request)

        do {
            return try APIDecoding.decoder.decode(T.self, from: data)
        } catch {
            // The status said success, so this is our bug or a version skew, never the
            // traveller's. It is reported as its own case so it cannot be mistaken for a
            // network problem and "retried" forever.
            throw .malformed(String(describing: error))
        }
    }
}

/// `{"error": "family_full"}`: a refusal's body, for the requests that have them.
nonisolated private struct RefusalBody: Decodable {
    let error: String
}

/// What can go wrong, in terms a screen can act on.
nonisolated enum APIError: Error, Equatable, Sendable {
    case offline
    case timedOut
    case unauthorized
    case notFound
    /// The request is fine; the plan does not include it. Answered by offering the plan,
    /// never by showing an error — nothing went wrong.
    case paymentRequired
    case rateLimited
    case server(status: Int)
    case unexpected(status: Int)
    case transport(String)
    case malformed(String)
    /// The request was called off on this side — a screen went away, or a pull to refresh
    /// was interrupted. Nothing failed, so nothing is shown: printing iOS's own word for it
    /// ("cancelled", "vazgeçildi") over an archive read as an error that never happened.
    case cancelled

    init(urlError: URLError) {
        switch urlError.code {
        case .cancelled:
            self = .cancelled
        case .notConnectedToInternet, .dataNotAllowed, .networkConnectionLost:
            self = .offline
        case .timedOut:
            self = .timedOut
        case .cannotConnectToHost, .cannotFindHost:
            self = .transport("Could not reach the server.")
        default:
            self = .transport(urlError.localizedDescription)
        }
    }

    /// Shown to the traveller. Says what happened and what to do, never an error code.
    var message: String {
        switch self {
        case .offline:
            "You are offline. Your archive is still here; new records will sync when you reconnect."
        case .timedOut:
            "The server took too long to answer. Try again in a moment."
        case .unauthorized:
            "Your session has expired. Sign in again to continue."
        case .notFound:
            "That record is no longer in your archive."
        case .paymentRequired:
            "This is part of Plus."
        case .rateLimited:
            "Too many requests at once. Wait a moment and try again."
        case .server:
            "Something went wrong on our side. This is not your doing, and nothing was lost."
        case .unexpected:
            "The server gave an answer we did not expect. Try again."
        case .transport(let detail):
            detail
        case .malformed:
            "We could not read the server's answer. Updating the app usually fixes this."
        case .cancelled:
            "Stopped before it finished. Try again."
        }
    }

    /// Whether trying the same request again could plausibly work.
    var isRetryable: Bool {
        switch self {
        case .offline, .timedOut, .rateLimited, .server, .transport: true
        // Asking again will not change the plan.
        case .unauthorized, .notFound, .paymentRequired, .unexpected, .malformed, .cancelled: false
        }
    }
}

/// Where the server lives.
///
/// A debug build talks to a server on the developer's own machine, which is why the
/// default is `localhost`. Release builds have no such default: shipping a build that
/// silently points at a laptop is worse than failing to build.
nonisolated enum APIConfiguration {
    static var baseURL: URL {
        if let override = ProcessInfo.processInfo.environment["TREYN_API_URL"],
           let url = URL(string: override) {
            return url
        }
        #if DEBUG
        return URL(string: "http://localhost:4000")!
        #else
        return URL(string: "https://api.treyn.app")!
        #endif
    }
}
