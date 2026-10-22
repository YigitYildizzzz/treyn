import SwiftUI

/// One aircraft, by its registration: what it is, the person's own flights on it, and
/// where it has flown this past week.
///
/// The person's flights come from their own archive and are always there. What the
/// aircraft is and where else it went come from AeroDataBox, so they can be missing: an
/// aircraft it does not know, or a day's lookups used up. Said so, rather than left blank.
struct AircraftView: View {
    let registration: String

    @Environment(AppSession.self) private var appSession
    @State private var aircraft: AircraftDTO?
    @State private var failed = false

    var body: some View {
        List {
            if let aircraft {
                Section {
                    if let details = aircraft.details {
                        if let model = details.model ?? details.typeName { LabeledContent("Aircraft", value: model) }
                        if let airline = details.airline { LabeledContent("Flown by", value: airline) }
                        if let age = details.ageYears {
                            LabeledContent("Age", value: String(localized: "\(age.formatted(.number.precision(.fractionLength(0...1)))) years"))
                        }
                        if let first = details.firstFlight.flatMap(Fmt.day(fromISO:)) {
                            LabeledContent("First flew", value: Fmt.fullDate(first))
                        }
                        if let seats = details.seats { LabeledContent("Seats", value: Fmt.number(seats)) }
                    } else {
                        Text(aircraft.limited
                             ? "Details about this aircraft can't be looked up again today."
                             : "We don't have details about this aircraft.")
                            .font(Type.callout)
                            .foregroundStyle(Palette.inkSecondary)
                    }
                } header: {
                    Text(aircraft.registration)
                }

                Section("Your flights on it") {
                    if aircraft.yours.isEmpty {
                        Text("None yet in your archive.")
                            .foregroundStyle(Palette.inkSecondary)
                    }
                    ForEach(aircraft.yours) { flight in
                        row(day: flight.day, number: flight.number, from: flight.from, to: flight.to)
                    }
                }

                if !aircraft.recent.isEmpty {
                    Section {
                        ForEach(aircraft.recent) { flight in
                            row(day: flight.day, number: flight.number, from: flight.from ?? "?", to: flight.to ?? "?")
                        }
                    } header: {
                        Text("This past week")
                    } footer: {
                        Text("From AeroDataBox.")
                    }
                }
            } else if failed {
                Text("This aircraft can't be looked up right now.")
                    .foregroundStyle(Palette.inkSecondary)
            } else {
                ProgressView().frame(maxWidth: .infinity)
            }
        }
        .navigationTitle(registration)
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
    }

    private func row(day: String, number: String?, from: String, to: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text("\(from) → \(to)")
                .font(Type.body)
                .foregroundStyle(Palette.ink)
            Text([Fmt.day(fromISO: day).map(Fmt.fullDate), number].compactMap { $0 }.joined(separator: " · "))
                .font(Type.caption)
                .foregroundStyle(Palette.inkSecondary)
        }
    }

    private func load() async {
        do throws(APIError) {
            aircraft = try await appSession.client.aircraft(registration)
        } catch {
            appSession.handleExpiry(error)
            failed = true
        }
    }
}
