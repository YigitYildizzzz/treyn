import Foundation

/// What the parser read out of a document, before anyone has agreed to it.
///
/// Times here are **local wall times** with no zone: `2026-09-27T07:15` is what the ticket
/// says, and a flight leaving at 07:15 leaves at 07:15 regardless of where the reader is
/// standing. They are decoded as strings on purpose, because turning them into instants
/// requires a zone the document did not supply, and guessing one is how a departure
/// silently moves three hours.
nonisolated struct DraftRecordDTO: Decodable, Sendable, Identifiable, Hashable {
    let kind: String
    let mode: String?
    let carrier: String?
    let serviceCode: String?

    let originCity: String?
    let originCode: String?
    let destinationCity: String?
    let destinationCode: String?

    let departureLocal: String?
    let arrivalLocal: String?

    let property: String?
    let checkIn: String?
    let checkOut: String?

    /// How you travelled, and on what.
    let cabinClass: String?
    let fareBrand: String?
    let aircraftRegistration: String?
    let roomType: String?
    /// Where the person sat, as the ticket prints it. Optional for drafts read before.
    let seat: String?
    let coach: String?
    let seatPosition: String?

    /// Fields the parser was not sure about. Shown in amber; never silently accepted.
    let lowConfidenceFields: [String]?
    /// Fields it could not find at all, which the person has to supply before confirming.
    let missingRequiredFields: [String]?

    /// Drafts have no server id of their own, so position within the job identifies them.
    var id: String {
        [kind, serviceCode, originCode, destinationCode, departureLocal, property]
            .compactMap { $0 }.joined(separator: "|")
    }

    var isStay: Bool { kind == "stay" }
    var uncertain: Set<String> { Set(lowConfidenceFields ?? []) }
    var missing: [String] { missingRequiredFields ?? [] }
    var isReady: Bool { missing.isEmpty }
}

/// What the whole booking cost, as the parser read it.
///
/// One total for the document rather than a price per leg, because that is how a booking
/// is actually charged: a return ticket is one payment covering two flights, and putting
/// the total on each would say the trip cost twice what it did.
nonisolated struct DraftTotalDTO: Decodable, Sendable, Hashable {
    /// Digits as printed: "10000.00". Kept as text so nothing is lost to a float before
    /// it reaches minor units.
    let amount: String
    let currency: String
    /// The day it was paid, not the day of travel.
    let purchaseDate: String

    var readable: String? {
        guard let value = Decimal(string: amount, locale: Locale(identifier: "en_US_POSIX"))
        else { return nil }
        return Money.formatted(Money.minor(value, currency), currency)
    }
}

nonisolated struct DraftDTO: Decodable, Sendable {
    let records: [DraftRecordDTO]
    /// Null when the document did not state a total we could read.
    let total: DraftTotalDTO?
    let documentLanguage: String?
    let model: String?
    /// True when the document contained text shaped like instructions to the parser.
    /// Surfaced rather than hidden: a person forwarding a booking deserves to know their
    /// document tried to talk to our software.
    let containsInstructionLikeText: Bool?
}

nonisolated struct ImportJobDTO: Decodable, Sendable, Identifiable {
    let id: String
    let state: String
    let source: String
    let errorCode: String?
    let createdAt: Date
    let senderAddress: String?
    /// Present only while the job is waiting on the person.
    let draft: DraftDTO?

    var isWaitingForReview: Bool { state == "draft_ready" && draft != nil }
    /// Arrived after the month's allowance was used. Kept, not read yet.
    var isHeld: Bool { state == "held" }
    /// Arrived before the person allowed bookings to be read. Kept, not read, not counted.
    var isAwaitingConsent: Bool { state == "awaiting_consent" }
    var records: [DraftRecordDTO] { draft?.records ?? [] }
    var total: DraftTotalDTO? { draft?.total }
}

nonisolated struct ImportListDTO: Decodable, Sendable {
    let items: [ImportJobDTO]
    /// Optional so an older server that does not send it still decodes.
    let quota: ImportQuotaDTO?
    /// Optional for the same reason.
    let aiConsent: AIConsentDTO?
}

/// Whether bookings may be read by the AI model that reads them, and whose model it is.
nonisolated struct AIConsentDTO: Codable, Sendable, Equatable {
    let granted: Bool
    /// "Anthropic": said by name in the app, because "a third party" tells nobody anything.
    let provider: String
}

/// The month's allowance, as the list reports it.
nonisolated struct ImportQuotaDTO: Codable, Sendable, Equatable {
    /// "member", "plus" or "tier777".
    let plan: String
    let used: Int
    let allowance: Int
    let remaining: Int
    /// "2026-10-22": when the next allowance begins.
    let resetsOn: String
    /// One allowance for a whole family on 777. Optional: older servers, older saved copies.
    let sharedWithFamily: Bool?
    /// 777's first month, which reads up to 500.
    let firstMonth: Bool?

    /// What a held booking is waiting for, in words. Nil on 777, which has no bigger plan
    /// to point at — its bookings are read at the reset, and that is all there is to say.
    var upgrade: String? {
        switch plan {
        case "member": "Plus"
        case "plus": "777"
        default: nil
        }
    }
}

/// What the app sends back when the person confirms.
///
/// Mirrors the draft rather than the archive: the server materialises places, evidence
/// and journeys from this, and sending it a half-built journey would move that decision
/// into the client where it cannot be checked.
nonisolated struct ConfirmRecord: Encodable, Sendable {
    let kind: String
    let mode: String?
    let originCity: String?
    /// Sent back alongside the city: a code identifies one airport or station, a city
    /// name can mean several, and the parser already worked this out.
    let originCode: String?
    let destinationCity: String?
    let destinationCode: String?
    let departureLocal: String?
    let arrivalLocal: String?
    let property: String?
    let checkIn: String?
    let checkOut: String?
    let carrier: String?
    let serviceCode: String?
    /// Carried back for the same reason the codes are: the parser already read these off
    /// the document, and dropping them here would silently lose what it found.
    let cabinClass: String?
    let fareBrand: String?
    let aircraftRegistration: String?
    let roomType: String?
    let seat: String?
    let coach: String?
    let seatPosition: String?
    /// Times the document did not print and the person left as our estimate: filed with
    /// low confidence and shown as "≈", never as the ticket's.
    let lowConfidenceFields: [String]?

    init(from draft: DraftRecordDTO, filling edit: DraftEdit? = nil) {
        kind = draft.kind
        mode = draft.mode
        // What the document printed always wins; the person fills only what it left out.
        originCity = draft.originCity ?? edit?.values["origin"]
        originCode = draft.originCode ?? edit?.values["origin_code"]
        destinationCity = draft.destinationCity ?? edit?.values["destination"] ?? edit?.values["city"]
        destinationCode = draft.destinationCode ?? edit?.values["destination_code"] ?? edit?.values["city_code"]
        departureLocal = draft.departureLocal ?? edit?.values["departure_local"]
        arrivalLocal = draft.arrivalLocal ?? edit?.values["arrival_local"]
        property = draft.property ?? edit?.values["property"]
        checkIn = draft.checkIn ?? edit?.values["check_in"]
        checkOut = draft.checkOut ?? edit?.values["check_out"]
        carrier = draft.carrier
        serviceCode = draft.serviceCode
        cabinClass = draft.cabinClass
        fareBrand = draft.fareBrand
        aircraftRegistration = draft.aircraftRegistration
        roomType = draft.roomType
        seat = draft.seat
        coach = draft.coach
        seatPosition = draft.seatPosition
        let estimated = (edit?.estimated ?? []).filter { edit?.values[$0] != nil }.sorted()
        lowConfidenceFields = estimated.isEmpty ? nil : estimated
    }
}

/// What the person supplied on the review screen for a field the document left out: wall
/// times as the ticket would print them ("2024-04-09T15:40", "2024-04-12"), and which of
/// them are still our estimate because they were never touched.
nonisolated struct DraftEdit: Sendable, Equatable {
    var values: [String: String] = [:]
    var estimated: Set<String> = []
    /// Times with nothing to estimate from — both ends of a leg missing — which the person
    /// has to set before the booking can be added.
    var mustSet: Set<String> = []

    /// What the review screen can fill: times, with our estimate until somebody sets them,
    /// and the place or the hotel's name, which only the person can give.
    static let fillable: Set<String> = [
        "departure_local", "arrival_local", "check_in", "check_out",
        "origin", "destination", "city", "property",
    ]

    /// The fields that name a place, chosen from the place list rather than estimated.
    static let places: Set<String> = ["origin", "destination", "city"]

    /// Ready to add: everything the document left out is filled, by the person or by an
    /// estimate they can see.
    static func isComplete(_ record: DraftRecordDTO, _ edit: DraftEdit?) -> Bool {
        guard !record.missing.isEmpty else { return true }
        guard let edit, record.missing.allSatisfy(fillable.contains) else { return false }
        return edit.mustSet.isEmpty && record.missing.allSatisfy {
            !(edit.values[$0] ?? "").trimmingCharacters(in: .whitespaces).isEmpty
        }
    }

    /// Our estimate for each time the document left out, from the time it did print: a
    /// rough journey length by mode, or a night for a stay. With nothing to go on, the
    /// person sets it.
    static func estimating(_ record: DraftRecordDTO) -> DraftEdit {
        var edit = DraftEdit()
        // Nothing to estimate a place or a name from: the person chooses them.
        edit.mustSet = Set(record.missing).intersection(places.union(["property"]))
        let hours: Double = switch record.mode {
        case "train": 3
        case "bus": 4
        case "ferry": 2
        default: 2
        }
        let pairs: [(String, String?, String?, TimeInterval)] = record.isStay
            ? [("check_in", record.checkIn, record.checkOut, -86_400), ("check_out", record.checkOut, record.checkIn, 86_400)]
            : [("departure_local", record.departureLocal, record.arrivalLocal, -hours * 3600),
               ("arrival_local", record.arrivalLocal, record.departureLocal, hours * 3600)]
        for (field, own, other, offset) in pairs where own == nil && record.missing.contains(field) {
            if let base = other.flatMap(date(from:)) {
                edit.values[field] = string(from: base.addingTimeInterval(offset), dateOnly: record.isStay)
                edit.estimated.insert(field)
            } else {
                edit.values[field] = string(from: .now, dateOnly: record.isStay)
                edit.mustSet.insert(field)
            }
        }
        return edit
    }

    /// Wall times have no zone. Read and written in UTC, and shown in UTC, so 07:15 on the
    /// ticket is 07:15 on the screen wherever the phone is.
    static let wallClock = TimeZone(secondsFromGMT: 0)!

    static func date(from value: String) -> Date? {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = wallClock
        formatter.dateFormat = value.count > 10 ? "yyyy-MM-dd'T'HH:mm" : "yyyy-MM-dd"
        return formatter.date(from: value)
    }

    static func string(from date: Date, dateOnly: Bool) -> String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = wallClock
        formatter.dateFormat = dateOnly ? "yyyy-MM-dd" : "yyyy-MM-dd'T'HH:mm"
        return formatter.string(from: date)
    }
}

nonisolated struct DiscardImportResponse: Decodable, Sendable {
    let id: String
    let state: String
    let refunded: Bool
}

/// Two trips that look like one: the way out and the way home.
nonisolated struct MergeSuggestionDTO: Decodable, Sendable, Identifiable, Equatable {
    struct End: Decodable, Sendable, Equatable {
        let id: String
        let title: String
        let startsAt: Date
        let endsAt: Date
    }
    let first: End
    let second: End
    /// Where the first ends and the second begins: "Bodrum".
    let place: String

    var id: String { "\(first.id)|\(second.id)" }
}

nonisolated struct MergeSuggestionsResponse: Decodable, Sendable {
    let items: [MergeSuggestionDTO]
}

nonisolated struct ConfirmTotal: Encodable, Sendable {
    let amountMinor: Int
    let currency: String
    let paidOn: String
}

nonisolated struct ConfirmImportBody: Encodable, Sendable {
    let records: [ConfirmRecord]
    let journeyTitle: String?
    /// Sent only when the person has seen it. The parser proposes a price; it becomes a
    /// fact in the archive when they agree, exactly like every other field on that screen.
    let total: ConfirmTotal?
}

nonisolated struct ConfirmImportResponse: Decodable, Sendable {
    let id: String
    let state: String
    let replayed: Bool
}

// MARK: - Display

nonisolated extension DraftRecordDTO {
    /// `2026-09-27T07:15` as the document wrote it, rendered for reading.
    ///
    /// Parsed with a fixed, zone-free calendar so the string is shown exactly as the
    /// ticket says it. Formatting it through the device's zone would move 07:15 to 09:15
    /// for a reader in another country, which is precisely the bug this avoids.
    static func readableLocalTime(_ value: String?) -> String? {
        guard let value else { return nil }
        let parser = DateFormatter()
        parser.locale = Locale(identifier: "en_US_POSIX")
        parser.timeZone = TimeZone(secondsFromGMT: 0)
        parser.dateFormat = "yyyy-MM-dd'T'HH:mm"
        guard let date = parser.date(from: value) else { return value }

        let out = DateFormatter()
        out.locale = Fmt.appLocale
        out.timeZone = TimeZone(secondsFromGMT: 0)
        out.setLocalizedDateFormatFromTemplate("d MMM HH:mm")
        return out.string(from: date)
    }

    /// "2026-11-27" as the ticket's date, for reading: "27 Nov 2026".
    static func readableDay(_ value: String?) -> String? {
        guard let value, let date = DraftEdit.date(from: value) else { return value }
        return date.formatted(Date.FormatStyle(date: .abbreviated, time: .omitted, locale: Fmt.appLocale, timeZone: DraftEdit.wallClock))
    }

    var readableCheckIn: String? { Self.readableDay(checkIn) }
    var readableCheckOut: String? { Self.readableDay(checkOut) }

    var readableDeparture: String? { Self.readableLocalTime(departureLocal) }
    var readableArrival: String? { Self.readableLocalTime(arrivalLocal) }

    /// A one-line summary for a card: "IST to EDI" or the hotel's name.
    var headline: String {
        if isStay { return property ?? destinationCity ?? "Stay" }
        let from = originCode ?? originCity ?? "?"
        let to = destinationCode ?? destinationCity ?? "?"
        return "\(from) to \(to)"
    }

    /// A place as a person writes it. Airline emails print "ISTANBUL" and "MILAS/BODRUM";
    /// the archive will say Istanbul and Bodrum once the places are resolved, and this
    /// screen should not shout in the meantime.
    static func readableName(_ value: String?) -> String? {
        guard let value, !value.isEmpty else { return nil }
        guard value == value.uppercased(), value.contains(where: \.isLetter) else { return value }
        return value.capitalized(with: Locale(identifier: "en_US_POSIX"))
    }

    var readableOrigin: String? { Self.readableName(originCity) }
    var readableDestination: String? { Self.readableName(destinationCity) }

    /// "Istanbul to Milas/Bodrum", or the hotel's name.
    var readableHeadline: String {
        if isStay { return property ?? readableDestination ?? readableOrigin ?? String(localized: "Stay") }
        let from = readableOrigin ?? originCode ?? "?"
        let to = readableDestination ?? destinationCode ?? "?"
        return String(localized: "\(from) to \(to)")
    }

    /// What the document left out, said the way a person would.
    var missingSentence: String? {
        let names = missing.map(Self.readableField)
        guard !names.isEmpty else { return nil }
        return String(localized: "Not on the ticket: \(names.formatted(.list(type: .and)))")
    }

    static func readableField(_ field: String) -> String {
        switch field {
        case "departure_local": String(localized: "departure time")
        case "arrival_local": String(localized: "arrival time")
        case "origin", "origin_city", "origin_code": String(localized: "where it leaves from")
        case "destination", "destination_city", "destination_code": String(localized: "where it arrives")
        case "property": String(localized: "the hotel's name")
        case "check_in": String(localized: "check-in date")
        case "check_out": String(localized: "check-out date")
        case "city": String(localized: "the city")
        default: field.replacingOccurrences(of: "_", with: " ")
        }
    }

    var subhead: String? {
        if isStay {
            guard let city = destinationCity ?? originCity else { return nil }
            return city
        }
        return [carrier, serviceCode].compactMap { $0 }.joined(separator: " ")
    }

    /// "Coach 7 · Seat 61 · Aisle", as the trip will show it.
    var seatLine: String? {
        var parts: [String] = []
        if let coach, !coach.isEmpty { parts.append(String(localized: "Coach \(coach)")) }
        if let seat, !seat.isEmpty { parts.append(String(localized: "Seat \(seat)")) }
        if let position = seatPosition.flatMap(SeatPosition.init(rawValue:)) { parts.append(position.displayName) }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    /// "Business · TC-LTA" — what the document said about how you travelled.
    var classLine: String? {
        let parts = isStay
            ? [roomType]
            : [cabinClass.map(readableClass), fareBrand, seatLine, aircraftRegistration]
        let present = parts.compactMap { $0 }.filter { !$0.isEmpty }
        return present.isEmpty ? nil : present.joined(separator: " · ")
    }

    private func readableClass(_ wire: String) -> String {
        switch wire {
        case "premium_economy": "Premium Economy"
        default: wire.prefix(1).uppercased() + wire.dropFirst()
        }
    }
}
