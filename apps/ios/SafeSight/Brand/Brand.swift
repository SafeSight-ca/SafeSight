import SwiftUI

/// SafeSight brand (01-Brand/SafeSight_Expanded_Brand_Pack): black and white are the
/// identity, Safety Yellow (#FFC107) is an accent for key states and the main action.
/// The logo and wordmark are artwork from the pack (Assets.xcassets), never retyped text.
enum Brand {
  static let yellow = Color("SafetyYellow")
  static let tagline = "Safety Through Intelligence"
  static let descriptor = "Wearable AI for construction safety"
}

/// The horizontal logo (S mark + wordmark). Takes the colour of the text around it.
struct BrandLogo: View {
  var height: CGFloat = 26
  var body: some View {
    Image("BrandLogo")
      .renderingMode(.template)
      .resizable()
      .scaledToFit()
      .frame(height: height)
      .accessibilityLabel("SafeSight")
  }
}

/// The S mark alone.
struct BrandMark: View {
  var size: CGFloat = 28
  var body: some View {
    Image("BrandMark")
      .renderingMode(.template)
      .resizable()
      .scaledToFit()
      .frame(width: size, height: size)
      .accessibilityHidden(true)
  }
}

/// Tagline style from the brand guide: semibold, uppercase, wide letter spacing.
struct BrandTagline: View {
  var text = Brand.tagline
  var color: Color = Brand.yellow
  var body: some View {
    Text(text.uppercased())
      .font(.caption.weight(.semibold))
      .tracking(2.4)
      .foregroundStyle(color)
  }
}

/// The short Safety Yellow bar used across the brand pack.
struct AccentBar: View {
  var body: some View {
    Capsule().fill(Brand.yellow).frame(width: 48, height: 5)
  }
}

/// The main action: Safety Yellow with black text (brand: yellow for calls to action).
struct PrimaryActionStyle: ButtonStyle {
  @Environment(\.isEnabled) private var isEnabled
  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .font(.headline)
      .foregroundStyle(.black)
      .background(Brand.yellow.opacity(configuration.isPressed ? 0.8 : 1), in: RoundedRectangle(cornerRadius: 12))
      .opacity(isEnabled ? 1 : 0.45)
  }
}

/// Secondary actions: black outline (white in dark mode).
struct OutlineActionStyle: ButtonStyle {
  @Environment(\.isEnabled) private var isEnabled
  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .font(.headline)
      .foregroundStyle(.primary)
      .background(RoundedRectangle(cornerRadius: 12).strokeBorder(.primary, lineWidth: 1.5))
      .opacity(isEnabled ? (configuration.isPressed ? 0.6 : 1) : 0.45)
  }
}
