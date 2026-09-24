import SwiftUI

/// What a record cost.
///
/// The number on its own decays. "I paid 10.000 ₺" is a fact about January 2025 that means
/// something quite different by 2027, and in a currency that moves it can mean something
/// different by the summer. So the amount is never shown alone: tapping it opens what it
/// was worth the day it was paid, beside what the same money is worth now.
///
/// Miles sit beside money and are never added to it. There is no true answer to what a
/// mile is worth, and a total that invents one is a number the traveller cannot check.
struct PriceSection: View {
    let payment: PaymentDTO?
    let onEdit: () -> Void

    @State private var isExpanded = false

    var body: some View {
        VStack(alignment: .leading, spacing: Space.m) {
            SectionHeader(title: "What it cost")

            if let payment, payment.hasMoney || payment.hasMiles {
                priced(payment)
            } else {
                unpriced
            }
        }
    }

    // MARK: Priced

    @ViewBuilder
    private func priced(_ payment: PaymentDTO) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Button {
                withAnimation(.snappy(duration: 0.22)) { isExpanded.toggle() }
            } label: {
                HStack(alignment: .firstTextBaseline, spacing: Space.m) {
                    VStack(alignment: .leading, spacing: 2) {
                        if let minor = payment.amountMinor, let currency = payment.currency {
                            Text(Money.formatted(minor, currency))
                                .font(Type.figure)
                                .foregroundStyle(Palette.ink)
                        }
                        if payment.hasMiles, let miles = payment.miles {
                            Text(milesLine(miles, payment.milesProgram))
                                .font(payment.hasMoney ? Type.caption : Type.figure)
                                .foregroundStyle(payment.hasMoney ? Palette.inkSecondary : Palette.ink)
                        }
                        if let paidOn = payment.paidOn {
                            Text("Paid \(readableDay(paidOn))")
                                .font(Type.caption)
                                .foregroundStyle(Palette.inkTertiary)
                        }
                    }

                    Spacer(minLength: Space.s)

                    if !payment.then.isEmpty {
                        Image(systemName: isExpanded ? "chevron.up" : "chevron.down")
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundStyle(Palette.inkTertiary)
                    }
                }
                .padding(Space.l)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(payment.then.isEmpty)
            .accessibilityHint(payment.then.isEmpty ? "" : "Shows what this was worth in other currencies")

            if isExpanded && !payment.then.isEmpty {
                Hairline(inset: Space.l)
                conversions(payment)
            }

            Hairline(inset: Space.l)
            Button(action: onEdit) {
                HStack {
                    Text("Change")
                        .font(Type.callout)
                        .foregroundStyle(Palette.navy)
                    Spacer()
                }
                .padding(Space.l)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        }
        .cardSurface()
    }

    private func conversions(_ payment: PaymentDTO) -> some View {
        VStack(spacing: 0) {
            HStack {
                Text("Then")
                    .font(Type.caption)
                    .foregroundStyle(Palette.inkTertiary)
                Spacer()
                Text("Now")
                    .font(Type.caption)
                    .foregroundStyle(Palette.inkTertiary)
            }
            .padding(.horizontal, Space.l)
            .padding(.top, Space.m)

            ForEach(payment.then, id: \.currency) { then in
                let now = payment.now.first { $0.currency == then.currency }
                HStack(alignment: .firstTextBaseline, spacing: Space.m) {
                    Text(then.currency)
                        .font(Type.code)
                        .foregroundStyle(Palette.inkTertiary)
                        .frame(width: 38, alignment: .leading)

                    Text(Money.formatted(then.amountMinor, then.currency))
                        .font(Type.body)
                        .foregroundStyle(Palette.ink)

                    Spacer(minLength: Space.s)

                    if let now {
                        Text(Money.formatted(now.amountMinor, now.currency))
                            .font(Type.body)
                            // Coloured only when it moved enough to be worth noticing, so
                            // the colour means something rather than decorating every row.
                            .foregroundStyle(tint(then: then, now: now))
                    }
                }
                .padding(.horizontal, Space.l)
                .padding(.vertical, Space.s)
            }

            Text(footnote(payment))
                .font(Type.caption)
                .foregroundStyle(Palette.inkTertiary)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, Space.l)
                .padding(.bottom, Space.m)
        }
    }

    /// Green when the same money buys more now, amber when it buys less, plain when the
    /// difference is under a twentieth and reading anything into it would be noise.
    private func tint(then: ConversionDTO, now: ConversionDTO) -> Color {
        guard then.amountMinor > 0 else { return Palette.ink }
        let ratio = Double(now.amountMinor) / Double(then.amountMinor)
        if ratio > 1.05 { return Palette.forest }
        if ratio < 0.95 { return Palette.unverified }
        return Palette.ink
    }

    private func footnote(_ payment: PaymentDTO) -> String {
        let base = "\"Then\" uses the exchange rate on the day you paid. \"Now\" uses today's."
        // A weekend or a public holiday has no fixing, so the rate is the last one
        // published before it. Said plainly rather than passed off as that day's.
        return payment.approximate
            ? base + " No rate was published that day, so the last one before it was used."
            : base
    }

    private func milesLine(_ miles: Int, _ program: String?) -> String {
        let count = miles.formatted(.number.grouping(.automatic))
        guard let program, !program.isEmpty else { return "\(count) miles" }
        return "\(count) \(program) miles"
    }

    private func readableDay(_ iso: String) -> String {
        guard let date = Fmt.day(fromISO: iso) else { return iso }
        return Fmt.fullDate(date)
    }

    // MARK: Unpriced

    private var unpriced: some View {
        Button(action: onEdit) {
            HStack(spacing: Space.m) {
                Image(systemName: "plus.circle")
                    .font(.system(size: 15))
                    .foregroundStyle(Palette.navy)
                VStack(alignment: .leading, spacing: 2) {
                    Text("Add what you paid")
                        .font(Type.callout)
                        .foregroundStyle(Palette.navy)
                    // Says why it is worth the twenty seconds, rather than assuming.
                    Text("Kept with the exchange rate on the day, so it still means something years later.")
                        .font(Type.caption)
                        .foregroundStyle(Palette.inkTertiary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
            }
            .padding(Space.l)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .cardSurface()
    }
}
