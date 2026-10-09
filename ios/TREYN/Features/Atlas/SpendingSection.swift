import SwiftUI

/// A year of travel, added up.
///
/// The one place Plus is asked for on this screen, and it asks honestly. A free account is
/// not shown a blurred figure — that would be a number we made up, dressed as one we are
/// withholding. It is told the true thing it already has: how many trips it has priced,
/// and what adding them up would show.
///
/// Whether the plan covers it is the server's answer, not the app's. The request is made
/// either way, and a 402 is what turns this into the offer. Duplicating the plan rules on
/// the phone is how the two end up disagreeing.
struct SpendingSection: View {
    @Environment(Archive.self) private var archive
    @Environment(AppSession.self) private var appSession

    @State private var year: Int = Calendar.current.component(.year, from: .now)
    @State private var showingPlans = false
    @State private var state: LoadState = .idle

    private enum LoadState: Equatable {
        case idle, loading, locked, failed(String)
        case loaded(YearSpendID)
    }

    /// `YearSpendDTO` is not Equatable; the state only needs to know which year it holds.
    private struct YearSpendID: Equatable { let year: Int }
    @State private var spend: YearSpendDTO?

    /// Years with at least one trip, newest first. Never a year the person has no record
    /// of — a picker full of empty years reads as an archive with holes in it.
    private var years: [Int] {
        let calendar = Calendar.current
        let all = Set(archive.past.map { calendar.component(.year, from: $0.start) })
        return all.sorted(by: >)
    }

    private var pricedTripsThisYear: Int {
        let calendar = Calendar.current
        return archive.past.filter {
            calendar.component(.year, from: $0.start) == year && ($0.total?.hasAnything ?? false)
        }.count
    }

    var body: some View {
        if !years.isEmpty {
            VStack(alignment: .leading, spacing: Space.m) {
                HStack(alignment: .firstTextBaseline) {
                    SectionHeader(title: "What it cost")
                    Spacer()
                    if years.count > 1 {
                        Picker("Year", selection: $year) {
                            ForEach(years, id: \.self) { Text(String($0)).tag($0) }
                        }
                        .pickerStyle(.menu)
                        .tint(Palette.navy)
                    }
                }

                content
            }
            .task(id: year) { await load() }
            .onAppear {
                if !years.contains(year), let latest = years.first { year = latest }
            }
        }
    }

    @ViewBuilder
    private var content: some View {
        switch state {
        case .idle, .loading:
            LoadingNote(label: "Adding up what it cost")
        case .locked:
            locked
        case .failed(let message):
            RetryNote(message: message) { Task { await load() } }
        case .loaded:
            if let spend { loaded(spend) }
        }
    }

    // MARK: Plus

    @ViewBuilder
    private func loaded(_ spend: YearSpendDTO) -> some View {
        if spend.then.amountMinor == 0 && spend.miles.isEmpty {
            Text("No prices recorded for \(String(spend.year)) yet. Add what a trip cost on its page and it shows up here.")
                .font(Type.callout)
                .foregroundStyle(Palette.inkSecondary)
                .fixedSize(horizontal: false, vertical: true)
                .padding(Space.l)
                .frame(maxWidth: .infinity, alignment: .leading)
                .cardSurface()
        } else {
            VStack(alignment: .leading, spacing: 0) {
                VStack(alignment: .leading, spacing: Space.xs) {
                    Text(spend.then.formatted)
                        .font(Type.display)
                        .foregroundStyle(Palette.ink)
                    Text("across \(spend.trips.count) \(spend.trips.count == 1 ? "trip" : "trips") in \(String(spend.year))")
                        .font(Type.callout)
                        .foregroundStyle(Palette.inkSecondary)
                    if spend.now.amountMinor != spend.then.amountMinor {
                        Text("Worth \(spend.now.formatted) at today's rates")
                            .font(Type.caption)
                            .foregroundStyle(Palette.inkTertiary)
                    }
                }
                .padding(Space.l)

                if let perKm = spend.perKm {
                    Hairline(inset: Space.l)
                    // In the phone's units: a cost per kilometre means little to somebody
                    // who has only ever driven in miles.
                    row(label: Fmt.usesMiles ? "Per mile" : "Per kilometre",
                        value: Fmt.usesMiles ? perMile(perKm).formatted : perKm.formatted,
                        detail: "\(Fmt.distance(kilometres: Double(spend.pricedKm))), great-circle")
                }

                ForEach(spend.miles, id: \.self) { entry in
                    Hairline(inset: Space.l)
                    row(label: entry.programTitle, value: entry.count, detail: nil)
                }

                if !spend.byCountry.isEmpty {
                    Hairline(inset: Space.l)
                    VStack(alignment: .leading, spacing: Space.s) {
                        Text("By destination")
                            .font(Type.caption)
                            .foregroundStyle(Palette.inkTertiary)
                        ForEach(spend.byCountry, id: \.country) { entry in
                            HStack {
                                Text(entry.country)
                                    .font(Type.callout)
                                    .foregroundStyle(Palette.ink)
                                Spacer()
                                Text(entry.then.formatted)
                                    .font(Type.figureSmall)
                                    .foregroundStyle(Palette.inkSecondary)
                            }
                        }
                    }
                    .padding(Space.l)
                }
            }
            .cardSurface()

            // Said out loud, because a total that silently skips half the year's trips is
            // one somebody will quote as what they spent.
            if spend.unpricedTrips > 0 {
                Text("\(spend.unpricedTrips) \(spend.unpricedTrips == 1 ? "trip" : "trips") that year \(spend.unpricedTrips == 1 ? "has" : "have") no price yet, so \(spend.unpricedTrips == 1 ? "it is" : "they are") not in this total.")
                    .font(Type.caption)
                    .foregroundStyle(Palette.inkTertiary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Text("Each payment is converted at the rate on the day it was paid, then added.")
                .font(Type.caption)
                .foregroundStyle(Palette.inkTertiary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    /// The server's cost per great-circle kilometre, as a cost per mile.
    private func perMile(_ perKm: MoneyDTO) -> MoneyDTO {
        MoneyDTO(currency: perKm.currency,
                 amountMinor: Int((Double(perKm.amountMinor) * Fmt.kilometresPerMile).rounded()))
    }

    private func row(label: String, value: String, detail: String?) -> some View {
        HStack(alignment: .firstTextBaseline) {
            VStack(alignment: .leading, spacing: 2) {
                Text(label)
                    .font(Type.callout)
                    .foregroundStyle(Palette.ink)
                if let detail {
                    Text(detail)
                        .font(Type.caption)
                        .foregroundStyle(Palette.inkTertiary)
                }
            }
            Spacer()
            Text(value)
                .font(Type.figureSmall)
                .foregroundStyle(Palette.inkSecondary)
        }
        .padding(Space.l)
    }

    // MARK: Free

    private var locked: some View {
        VStack(alignment: .leading, spacing: Space.m) {
            // A true figure the person already owns, not a blurred one we invented.
            Text(pricedTripsThisYear == 0
                 ? "Plus adds up what your travel cost."
                 : "You've priced \(pricedTripsThisYear) \(pricedTripsThisYear == 1 ? "trip" : "trips") in \(String(year)). Plus adds them up.")
                .font(Type.bodyEmphasis)
                .foregroundStyle(Palette.ink)
                .fixedSize(horizontal: false, vertical: true)

            VStack(alignment: .leading, spacing: Space.xs) {
                bullet("The year's total, in your own currency")
                bullet("What it would cost at today's rates")
                bullet("Spend by destination and by distance")
            }

            Button("See plans") { showingPlans = true }
                .buttonStyle(SecondaryButtonStyle())

            Text("What each trip cost stays free, on every plan.")
                .font(Type.caption)
                .foregroundStyle(Palette.inkTertiary)
        }
        .padding(Space.l)
        .frame(maxWidth: .infinity, alignment: .leading)
        .cardSurface()
        .sheet(isPresented: $showingPlans, onDismiss: {
            Task { await load() }
        }) {
            PlansView()
        }
    }

    private func bullet(_ text: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: Space.s) {
            Image(systemName: "checkmark")
                .font(.system(size: 10, weight: .semibold))
                .foregroundStyle(Palette.brass)
            Text(text)
                .font(Type.callout)
                .foregroundStyle(Palette.inkSecondary)
        }
    }

    // MARK: Loading

    private func load() async {
        state = .loading
        do throws(APIError) {
            let result = try await appSession.client.spending(year: year)
            spend = result
            state = .loaded(YearSpendID(year: result.year))
        } catch {
            switch error {
            case .paymentRequired:
                state = .locked
            default:
                appSession.handleExpiry(error)
                state = .failed(error.message)
            }
        }
    }
}
