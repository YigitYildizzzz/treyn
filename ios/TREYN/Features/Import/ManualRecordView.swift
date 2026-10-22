import SwiftUI

/// Adding a trip by hand, for the ticket nobody kept.
///
/// It files the person's word and says so plainly: on the map and in the archive, earning
/// no status, because nothing backs it. The form asks only what a memory can answer —
/// where, and roughly when — and leaves everything a ticket would print as optional.
/// Forwarding the booking later upgrades this same record instead of adding a second one;
/// that is the server's promise, and the note at the bottom repeats it.
struct ManualRecordView: View {
    /// Closes whatever presented this once a record is filed. Nil: just this sheet closes.
    var onFiled: (() -> Void)?

    @Environment(\.dismiss) private var dismiss
    @Environment(AppSession.self) private var appSession
    @Environment(Archive.self) private var archive

    enum Kind: String, CaseIterable, Identifiable {
        case flight, train, bus, ferry, stay
        var id: Self { self }

        var label: LocalizedStringKey {
            switch self {
            case .flight: "Flight"
            case .train: "Train"
            case .bus: "Bus"
            case .ferry: "Ferry"
            case .stay: "Stay"
            }
        }

        var transportMode: TransportMode { TransportMode(rawValue: rawValue) ?? .flight }
    }

    @State private var kind: Kind = .flight

    @State private var origin: PickedPlace?
    @State private var destination: PickedPlace?
    @State private var departure: Date
    @State private var arrival: Date
    @State private var timesApproximate = false
    @State private var carrier = ""
    /// A flight's airline typed by hand because it is not on the list.
    @State private var carrierIsOther = false
    @State private var serviceCode = ""
    @State private var cabin: CabinClass?
    @State private var seat = ""
    @State private var coach = ""
    @State private var seatPosition: SeatPosition?

    @State private var property = ""
    @State private var place: PickedPlace?
    @State private var checkIn: Date
    @State private var checkOut: Date
    @State private var roomType = ""

    /// Filling a flight in from its number: under way, and what came of it.
    @State private var lookingUp = false
    @State private var lookupNote: String?
    /// Set while a looked-up flight's times go in, so the arrival is not moved with them.
    @State private var keepArrival = false

    @State private var isSaving = false
    @State private var problem: String?
    @State private var alreadyInArchive = false

    init(onFiled: (() -> Void)? = nil) {
        self.onFiled = onFiled
        // The next whole hour, a two-hour leg, a two-night stay: a starting point that is
        // plainly a default, and a couple of taps from whatever really happened.
        let calendar = Calendar.current
        let start = calendar.nextDate(
            after: .now, matching: DateComponents(minute: 0), matchingPolicy: .nextTime,
        ) ?? .now
        _departure = State(initialValue: start)
        _arrival = State(initialValue: start.addingTimeInterval(2 * 3600))
        let today = calendar.startOfDay(for: .now)
        _checkIn = State(initialValue: today)
        _checkOut = State(initialValue: calendar.date(byAdding: .day, value: 2, to: today) ?? today)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Picker("Type", selection: $kind) {
                        ForEach(Kind.allCases) { Text($0.label).tag($0) }
                    }
                    .pickerStyle(.segmented)
                }

                if kind == .stay { stayFields } else { legFields }

                Section {
                    Label {
                        Text("Added by hand, it's on your map and in your archive, but it doesn't earn status: nothing backs it. Forward the booking later and this same record is upgraded.")
                    } icon: {
                        Image(systemName: "hand.draw")
                    }
                    .font(Type.caption)
                    .foregroundStyle(Palette.inkSecondary)
                }

                if alreadyInArchive {
                    Section {
                        Text("This is already in your archive, most likely from a booking you forwarded.")
                            .font(Type.callout)
                            .foregroundStyle(Palette.ink)
                        Button("Close") { finish() }
                    }
                }

                if let problem {
                    Section {
                        Text(problem)
                            .font(Type.callout)
                            .foregroundStyle(Palette.alert)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
            .navigationTitle("Add by hand")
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
                            .disabled(!canSave)
                    }
                }
            }
            .onChange(of: kind) {
                // A class that belongs to another kind of transport is not a choice any more.
                if let cabin, !classes.contains(cabin) { self.cabin = nil }
                if let seatPosition, !SeatPosition.choices(for: kind.transportMode).contains(seatPosition) {
                    self.seatPosition = nil
                }
                problem = nil
                alreadyInArchive = false
            }
            // The arrival moves with the departure, so fixing the day does not leave the
            // arrival behind on the old one.
            .onChange(of: departure) { old, new in
                if keepArrival {
                    keepArrival = false
                    return
                }
                arrival = arrival.addingTimeInterval(new.timeIntervalSince(old))
            }
        }
        .interactiveDismissDisabled(isSaving)
    }

    // MARK: Legs

    @ViewBuilder
    private var legFields: some View {
        Section("Route") {
            NavigationLink {
                PlacePickerView(title: "From", airports: kind == .flight, stationsFor: kind.transportMode, selection: $origin)
            } label: {
                LabeledContent("From") { placeLabel(origin) }
            }
            NavigationLink {
                PlacePickerView(title: "To", airports: kind == .flight, stationsFor: kind.transportMode, selection: $destination)
            } label: {
                LabeledContent("To") { placeLabel(destination) }
            }
        }

        Section {
            FormDatePicker(title: "Departs", selection: $departure)
            FormDatePicker(title: "Arrives", selection: $arrival)
            Toggle("I don't remember the times", isOn: $timesApproximate)
        } header: {
            Text("When")
        } footer: {
            Text("The times on the ticket, each in its own place's time.")
        }

        Section("Details, if you know them") {
            if kind == .flight {
                NavigationLink {
                    AirlinePicker(selection: $carrier, isOther: $carrierIsOther) { airline in
                        // The flight number starts with the airline's code; filled only
                        // while it is empty, never over what somebody typed.
                        if serviceCode.isEmpty { serviceCode = airline.code }
                    }
                } label: {
                    LabeledContent("Airline") {
                        Text(carrierIsOther ? String(localized: "Other") : (carrier.isEmpty ? String(localized: "Choose") : carrier))
                            .foregroundStyle(carrier.isEmpty && !carrierIsOther ? Palette.inkTertiary : Palette.ink)
                    }
                }
                if carrierIsOther {
                    TextField("Airline name", text: $carrier)
                        .textInputAutocapitalization(.words)
                }
            } else {
                TextField("Operator", text: $carrier)
                    .textInputAutocapitalization(.words)
            }
            TextField(serviceLabel, text: $serviceCode)
                .textInputAutocapitalization(.characters)
                .autocorrectionDisabled()
            if kind == .flight {
                // The number and the day are enough for most flights: where it went from
                // and to, and when, filled in rather than typed.
                Button {
                    Task { await fillInFromFlightNumber() }
                } label: {
                    HStack {
                        Label("Fill in from the flight number", systemImage: "wand.and.stars")
                        Spacer()
                        if lookingUp { ProgressView() }
                    }
                }
                .disabled(lookingUp || flightNumber == nil)
                if let lookupNote {
                    Text(lookupNote)
                        .font(Type.caption)
                        .foregroundStyle(Palette.inkSecondary)
                }
            }
            Picker("Class", selection: $cabin) {
                Text("Not set").tag(CabinClass?.none)
                ForEach(classes, id: \.self) { Text($0.displayName).tag(CabinClass?.some($0)) }
            }
            // Under the class: where in it. A train has coaches; a ferry has cabins.
            if kind == .train {
                TextField("Coach", text: $coach)
                    .textInputAutocapitalization(.characters)
                    .autocorrectionDisabled()
            }
            TextField(kind == .ferry ? "Seat or cabin" : "Seat", text: $seat)
                .textInputAutocapitalization(.characters)
                .autocorrectionDisabled()
            Picker("Position", selection: $seatPosition) {
                Text("Not set").tag(SeatPosition?.none)
                ForEach(SeatPosition.choices(for: kind.transportMode)) { Text($0.displayName).tag(SeatPosition?.some($0)) }
            }
        }
    }

    private var serviceLabel: LocalizedStringKey {
        switch kind {
        case .flight: "Flight number"
        case .train: "Train number"
        default: "Service number"
        }
    }

    private var classes: [CabinClass] {
        switch kind {
        case .flight: [.economy, .premiumEconomy, .business, .first]
        case .train: [.standard, .first, .sleeper]
        case .bus, .ferry: [.standard, .business]
        case .stay: []
        }
    }

    // MARK: Stays

    @ViewBuilder
    private var stayFields: some View {
        Section("Where") {
            TextField("Hotel or place you stayed", text: $property)
                .textInputAutocapitalization(.words)
            NavigationLink {
                PlacePickerView(title: "City", airports: false, selection: $place)
            } label: {
                LabeledContent("City") { placeLabel(place) }
            }
        }

        Section("When") {
            FormDatePicker(title: "Check-in", selection: $checkIn, components: .date)
            FormDatePicker(title: "Check-out", selection: $checkOut, from: checkIn, components: .date)
        }

        Section("Details, if you know them") {
            TextField("Room type", text: $roomType)
                .textInputAutocapitalization(.words)
        }
    }

    // MARK: Saving

    /// What was typed as a flight number, if it is one: "TK 1343" is TK1343.
    private var flightNumber: String? {
        let number = serviceCode.uppercased().filter { $0.isLetter || $0.isNumber }
        return number.wholeMatch(of: /[A-Z0-9]{2}[A-Z]?\d{1,4}[A-Z]?/) != nil ? number : nil
    }

    /// The route and the times of the flight on the day in "Departs".
    private func fillInFromFlightNumber() async {
        guard let number = flightNumber else { return }
        lookingUp = true
        defer { lookingUp = false }
        do throws(APIError) {
            guard let found = try await appSession.client.lookUpFlight(number, on: Fmt.isoDay(departure)) else {
                lookupNote = String(localized: "We don't know \(number) on that day yet. Fill it in by hand.")
                return
            }
            origin = PickedPlace(city: found.origin.city, code: found.origin.code)
            destination = PickedPlace(city: found.destination.city, code: found.destination.code)
            if let departs = Fmt.localMinute(fromISO: found.departureLocal),
               let arrives = Fmt.localMinute(fromISO: found.arrivalLocal) {
                keepArrival = departs != departure
                departure = departs
                arrival = arrives
                timesApproximate = false
            }
            if carrier.isEmpty, let airline = found.carrier { carrier = airline }
            serviceCode = number
            lookupNote = found.sourceLine
        } catch .rateLimited {
            lookupNote = String(localized: "That's a lot of flights looked up today. Fill this one in by hand, or try again tomorrow.")
        } catch {
            appSession.handleExpiry(error)
            lookupNote = String(localized: "Flights can't be looked up right now. Fill this one in by hand.")
        }
    }

    private func placeLabel(_ place: PickedPlace?) -> some View {
        let text: String = {
            guard let place else { return String(localized: "Choose") }
            if kind == .flight, let code = place.code { return "\(place.city) · \(code)" }
            return place.station ?? place.city
        }()
        return Text(text).foregroundStyle(place == nil ? Palette.inkTertiary : Palette.ink)
    }

    private var canSave: Bool {
        guard !isSaving else { return false }
        if kind == .stay {
            return !trimmed(property).isEmpty && place != nil
        }
        guard let origin, let destination else { return false }
        return origin != destination
    }

    private func save() {
        isSaving = true
        problem = nil
        alreadyInArchive = false

        let body: ManualRecordBody
        if kind == .stay, let place {
            body = .stay(ManualStayBody(
                property: trimmed(property),
                place: place.dto,
                checkIn: Fmt.isoDay(checkIn),
                checkOut: Fmt.isoDay(checkOut),
                roomType: optional(roomType),
            ))
        } else if let origin, let destination {
            body = .leg(ManualLegBody(
                mode: kind.rawValue,
                origin: origin.dto,
                destination: destination.dto,
                departureLocal: Fmt.isoLocalMinute(departure),
                arrivalLocal: Fmt.isoLocalMinute(arrival),
                timesApproximate: timesApproximate,
                carrier: optional(carrier),
                serviceCode: optional(serviceCode),
                cabinClass: cabin?.rawValue,
                seat: optional(seat),
                coach: kind == .train ? optional(coach) : nil,
                seatPosition: seatPosition.flatMap { SeatPosition.choices(for: kind.transportMode).contains($0) ? $0.rawValue : nil },
            ))
        } else {
            isSaving = false
            return
        }

        Task {
            defer { isSaving = false }
            do throws(APIError) {
                switch try await appSession.client.addRecord(body) {
                case .created:
                    await archive.load(using: appSession, force: true)
                    finish()
                case .alreadyInArchive:
                    alreadyInArchive = true
                case .refused(let reason):
                    problem = message(for: reason)
                case .overlaps(let other):
                    problem = other.message
                }
            } catch {
                appSession.handleExpiry(error)
                problem = error.message
            }
        }
    }

    private func finish() {
        if let onFiled { onFiled() } else { dismiss() }
    }

    /// Each refusal is something to fix on this form, so each says which thing.
    private func message(for reason: String) -> String {
        switch reason {
        case "arrives_before_departure":
            "Once each place's time zone is counted, this lands before it leaves. Check the times: they're the ones on the ticket, local to each end."
        case "checks_out_before_checking_in":
            "Check-out comes before check-in."
        case "implausible_date":
            "That date is outside what we can file. Check the year."
        default:
            "We couldn't file this. Check the places and the times."
        }
    }

    private func trimmed(_ text: String) -> String {
        text.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private func optional(_ text: String) -> String? {
        let value = trimmed(text)
        return value.isEmpty ? nil : value
    }
}
