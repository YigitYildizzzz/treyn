import SwiftUI

/// Correcting a record that is already in the archive.
///
/// The parser is right most of the time. This screen exists for the rest — and "the rest"
/// is exactly where an archive earns or loses trust, because a flight filed with the wrong
/// arrival is worse than one that was never filed.
///
/// Two things it says out loud. Times are edited as the ticket prints them, in the local
/// time of each end, because that is the only version of a departure a traveller can
/// check. And changing where a flight went costs the record its document: the note at the
/// bottom says so before the save, not after.
struct EditRecordView: View {
    let item: JourneyItem

    @Environment(Archive.self) private var archive
    @Environment(AppSession.self) private var appSession
    @Environment(\.dismiss) private var dismiss

    @State private var draft = Draft()
    @State private var isSaving = false
    @State private var errorMessage: String?
    @State private var showingDeleteConfirmation = false

    /// The editable shape of both kinds of record, as strings.
    ///
    /// Strings rather than typed values because that is what a text field holds, and
    /// because a half-typed date is a state the model has to survive without throwing away
    /// what the person is in the middle of writing.
    private struct Draft {
        var originCity = ""
        var originCode = ""
        var destinationCity = ""
        var destinationCode = ""
        var departure = Date()
        var arrival = Date()
        var carrier = ""
        var serviceCode = ""
        var cabinClass: String?
        var fareBrand = ""
        var aircraftRegistration = ""
        var seat = ""
        var coach = ""
        var seatPosition: SeatPosition?

        var property = ""
        var city = ""
        var code = ""
        var roomType = ""
        var checkIn = Date()
        var checkOut = Date()
    }

    private var isStay: Bool { if case .stay = item { true } else { false } }

    var body: some View {
        NavigationStack {
            Form {
                if isStay { stayFields } else { segmentFields }

                Section {
                    Text(provenanceWarning)
                        .font(Type.caption)
                        .foregroundStyle(Palette.inkTertiary)
                }

                Section {
                    Button("Remove from archive", role: .destructive) {
                        showingDeleteConfirmation = true
                    }
                    .disabled(isSaving)
                }

                if let errorMessage {
                    Section {
                        Text(errorMessage)
                            .font(Type.callout)
                            .foregroundStyle(Palette.alert)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
            .navigationTitle(isStay ? "Edit stay" : "Edit record")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    if isSaving {
                        ProgressView().controlSize(.small)
                    } else {
                        Button("Save") { save() }
                            .fontWeight(.semibold)
                    }
                }
            }
            .confirmationDialog(
                "Remove this from your archive?",
                isPresented: $showingDeleteConfirmation,
                titleVisibility: .visible
            ) {
                Button("Remove", role: .destructive) { remove() }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("It stops appearing in your journeys and on the atlas. Tell us within 30 days and we can put it back.")
            }
        }
        .onAppear(perform: fill)
        .interactiveDismissDisabled(isSaving)
    }

    // MARK: Fields

    @ViewBuilder
    private var segmentFields: some View {
        Section("From") {
            TextField("City", text: $draft.originCity)
                .textInputAutocapitalization(.words)
            TextField("Code (optional)", text: $draft.originCode)
                .textInputAutocapitalization(.characters)
                .autocorrectionDisabled()
            // Local to where it departs, and labelled so nobody reads it as their own
            // clock. The zone itself follows the place and is not edited directly.
            FormDatePicker(title: "Departs", selection: $draft.departure)
                .environment(\.timeZone, zone(originalDepartureZone))
        }

        Section("To") {
            TextField("City", text: $draft.destinationCity)
                .textInputAutocapitalization(.words)
            TextField("Code (optional)", text: $draft.destinationCode)
                .textInputAutocapitalization(.characters)
                .autocorrectionDisabled()
            FormDatePicker(title: "Arrives", selection: $draft.arrival)
                .environment(\.timeZone, zone(originalArrivalZone))
        }

        Section("Service") {
            TextField("Carrier", text: $draft.carrier)
            TextField("Number", text: $draft.serviceCode)
                .textInputAutocapitalization(.characters)
                .autocorrectionDisabled()
        }

        Section("How you travelled") {
            Picker("Class", selection: $draft.cabinClass) {
                Text("Not recorded").tag(String?.none)
                ForEach(classChoices, id: \.self) { value in
                    Text(CabinClass(rawValue: value)?.displayName ?? value)
                        .tag(String?.some(value))
                }
            }
            TextField("Fare name", text: $draft.fareBrand)
            // The machine, not the route. Uppercased on the way in so two records of the
            // same aircraft match however the airline printed it. A plane's only.
            if segmentMode == .flight {
                TextField("Aircraft registration", text: $draft.aircraftRegistration)
                    .textInputAutocapitalization(.characters)
                    .autocorrectionDisabled()
                if let registration = optional(draft.aircraftRegistration) {
                    NavigationLink("About this aircraft") {
                        AircraftView(registration: registration)
                    }
                }
            }
        }

        Section("Where you sat") {
            if segmentMode == .train {
                TextField("Coach", text: $draft.coach)
                    .textInputAutocapitalization(.characters)
                    .autocorrectionDisabled()
            }
            TextField(segmentMode == .ferry ? "Seat or cabin" : "Seat", text: $draft.seat)
                .textInputAutocapitalization(.characters)
                .autocorrectionDisabled()
            Picker("Position", selection: $draft.seatPosition) {
                Text("Not recorded").tag(SeatPosition?.none)
                ForEach(SeatPosition.choices(for: segmentMode)) { Text($0.displayName).tag(SeatPosition?.some($0)) }
            }
        }
    }

    private var segmentMode: TransportMode {
        if case .segment(let segment) = item { segment.mode } else { .flight }
    }

    @ViewBuilder
    private var stayFields: some View {
        Section("Where") {
            TextField("Property", text: $draft.property)
            TextField("City", text: $draft.city)
                .textInputAutocapitalization(.words)
            TextField("Code (optional)", text: $draft.code)
                .textInputAutocapitalization(.characters)
                .autocorrectionDisabled()
        }

        Section("Dates") {
            FormDatePicker(title: "Check in", selection: $draft.checkIn, components: .date)
            FormDatePicker(title: "Check out", selection: $draft.checkOut, components: .date)
        }

        Section("Room") {
            TextField("Room type", text: $draft.roomType)
        }
    }

    private var provenanceWarning: String {
        switch item.evidence {
        case .selfReported:
            "This record is already yours: you entered it, so editing changes nothing about where it came from."
        default:
            "Changing a place or a time means we can no longer show you the booking it came from, so the record becomes yours rather than the document's. Fixing a name or a number does not."
        }
    }

    // MARK: Zones

    private var originalDepartureZone: String? {
        if case .segment(let segment) = item { segment.departureTimezone } else { nil }
    }

    private var originalArrivalZone: String? {
        if case .segment(let segment) = item { segment.arrivalTimezone } else { nil }
    }

    private func zone(_ identifier: String?) -> TimeZone {
        identifier.flatMap(TimeZone.init(identifier:)) ?? .autoupdatingCurrent
    }

    // MARK: Loading and saving

    private func fill() {
        switch item {
        case .segment(let segment):
            draft.originCity = segment.origin.city
            draft.originCode = segment.origin.code ?? ""
            draft.destinationCity = segment.destination.city
            draft.destinationCode = segment.destination.code ?? ""
            draft.departure = segment.scheduledDeparture
            draft.arrival = segment.scheduledArrival
            draft.carrier = segment.carrier
            draft.serviceCode = segment.serviceCode ?? ""
            draft.cabinClass = segment.cabinClass
            draft.fareBrand = segment.fareBrand ?? ""
            draft.aircraftRegistration = segment.aircraftRegistration ?? ""
            draft.seat = segment.seat ?? ""
            draft.coach = segment.coach ?? ""
            draft.seatPosition = segment.seatPosition.flatMap(SeatPosition.init(rawValue:))
        case .stay(let stay):
            draft.property = stay.property
            draft.city = stay.place.city
            draft.code = stay.place.code ?? ""
            draft.checkIn = stay.checkIn
            draft.checkOut = stay.checkOut
            draft.roomType = stay.roomType ?? ""
        }
    }

    private func save() {
        isSaving = true
        errorMessage = nil
        Task {
            defer { isSaving = false }
            do throws(APIError) {
                switch item {
                case .segment(let segment):
                    let body = segmentEdit(from: segment)
                    // Nothing typed, nothing sent. A save that changes nothing should cost
                    // a round trip, not a record's provenance.
                    if body.isEmpty { dismiss(); return }
                    if case .overlaps(let other) = try await appSession.client.editSegment(
                        id: segment.id.uuidString, body
                    ) {
                        errorMessage = other.message
                        return
                    }
                case .stay(let stay):
                    let body = stayEdit(from: stay)
                    if body.isEmpty { dismiss(); return }
                    _ = try await appSession.client.editStay(id: stay.id.uuidString, body)
                }
                await archive.load(using: appSession, force: true)
                dismiss()
            } catch {
                appSession.handleExpiry(error)
                errorMessage = message(for: error)
            }
        }
    }

    private func remove() {
        isSaving = true
        errorMessage = nil
        Task {
            defer { isSaving = false }
            do throws(APIError) {
                switch item {
                case .segment(let segment):
                    _ = try await appSession.client.deleteSegment(id: segment.id.uuidString)
                case .stay(let stay):
                    _ = try await appSession.client.deleteStay(id: stay.id.uuidString)
                }
                await archive.load(using: appSession, force: true)
                dismiss()
            } catch {
                appSession.handleExpiry(error)
                errorMessage = message(for: error)
            }
        }
    }

    /// The server names what it refused; the app turns that into a sentence.
    private func message(for error: APIError) -> String {
        if case .unexpected(let status) = error, status == 422 {
            return "That change does not work. Check the times and the places."
        }
        if case .notFound = error {
            return RecordEditError.message(forCode: "not_found")
        }
        return error.message
    }

    // MARK: Diffing

    private func segmentEdit(from segment: Segment) -> SegmentEditBody {
        var body = SegmentEditBody()
        let originCity = draft.originCity.trimmingCharacters(in: .whitespaces)
        let destinationCity = draft.destinationCity.trimmingCharacters(in: .whitespaces)

        if !originCity.isEmpty, originCity != segment.origin.city { body.originCity = originCity }
        if optional(draft.originCode) != segment.origin.code { body.originCode = optional(draft.originCode) }
        if !destinationCity.isEmpty, destinationCity != segment.destination.city {
            body.destinationCity = destinationCity
        }
        if optional(draft.destinationCode) != segment.destination.code {
            body.destinationCode = optional(draft.destinationCode)
        }

        // Compared as the wall time each end will be stored as, so nudging a picker by a
        // few seconds does not register as a change to the minute the ticket prints.
        let departure = wallTime(draft.departure, in: originalDepartureZone)
        if departure != wallTime(segment.scheduledDeparture, in: originalDepartureZone) {
            body.departureLocal = departure
        }
        let arrival = wallTime(draft.arrival, in: originalArrivalZone)
        if arrival != wallTime(segment.scheduledArrival, in: originalArrivalZone) {
            body.arrivalLocal = arrival
        }

        let carrier = draft.carrier.trimmingCharacters(in: .whitespaces)
        if carrier != segment.carrier { body.carrier = carrier }
        if optional(draft.serviceCode) != segment.serviceCode {
            body.serviceCode = optional(draft.serviceCode)
        }
        if draft.cabinClass != segment.cabinClass { body.cabinClass = draft.cabinClass }
        // Not uppercased here: the fare name is the airline's own wording.
        if text(draft.fareBrand) != segment.fareBrand { body.fareBrand = text(draft.fareBrand) }
        if optional(draft.aircraftRegistration) != segment.aircraftRegistration {
            body.aircraftRegistration = optional(draft.aircraftRegistration)
        }
        // What is emptied goes as "", which the server keeps as none: a nil is left out
        // of the request, and left out means unchanged.
        if optional(draft.seat) != segment.seat { body.seat = optional(draft.seat) ?? "" }
        if optional(draft.coach) != segment.coach { body.coach = optional(draft.coach) ?? "" }
        if draft.seatPosition?.rawValue != segment.seatPosition {
            body.seatPosition = draft.seatPosition?.rawValue ?? ""
        }
        return body
    }

    private func stayEdit(from stay: Stay) -> StayEditBody {
        var body = StayEditBody()
        let property = draft.property.trimmingCharacters(in: .whitespaces)
        let city = draft.city.trimmingCharacters(in: .whitespaces)

        if !property.isEmpty, property != stay.property { body.property = property }
        if !city.isEmpty, city != stay.place.city { body.city = city }
        if optional(draft.code) != stay.place.code { body.code = optional(draft.code) }
        if day(draft.checkIn) != day(stay.checkIn) { body.checkIn = day(draft.checkIn) }
        if day(draft.checkOut) != day(stay.checkOut) { body.checkOut = day(draft.checkOut) }
        if text(draft.roomType) != stay.roomType { body.roomType = text(draft.roomType) }
        return body
    }

    /// The classes somebody can pick. `sleeper` and `standard` are real answers, not
    /// filler: a couchette is not economy, and a hotel has one class.
    private var classChoices: [String] {
        ["economy", "premium_economy", "business", "first", "sleeper", "standard"]
    }

    /// Trimmed but not uppercased — for text that is somebody's own wording.
    private func text(_ value: String) -> String? {
        let trimmed = value.trimmingCharacters(in: .whitespaces)
        return trimmed.isEmpty ? nil : trimmed
    }

    private func optional(_ value: String) -> String? {
        let trimmed = value.trimmingCharacters(in: .whitespaces)
        return trimmed.isEmpty ? nil : trimmed.uppercased()
    }

    /// `2026-09-27T07:15` in the given zone: the time the ticket prints.
    private func wallTime(_ date: Date, in identifier: String?) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone(identifier)
        let parts = calendar.dateComponents([.year, .month, .day, .hour, .minute], from: date)
        return String(
            format: "%04d-%02d-%02dT%02d:%02d",
            parts.year ?? 0, parts.month ?? 0, parts.day ?? 0, parts.hour ?? 0, parts.minute ?? 0,
        )
    }

    /// A stay's dates are days, so they are formatted in the device's calendar rather than
    /// converted through a zone that would push a check-in over midnight.
    private func day(_ date: Date) -> String {
        let parts = Calendar.autoupdatingCurrent.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
    }
}
