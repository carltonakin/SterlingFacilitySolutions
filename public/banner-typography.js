function bannerTypographyStyle({ headlineColor, headlineSize, subheadingColor, subheadingSize }) {
  const color = (name, value) => /^#[a-f\d]{6}$/i.test(value) ? `--banner-${name}-color:${value}` : "";
  const size = (name, value) => Number.isInteger(value) ? `--banner-${name}-size:${value}` : "";
  return [
    color("headline", headlineColor),
    size("headline", headlineSize),
    color("subheading", subheadingColor),
    size("subheading", subheadingSize)
  ].filter(Boolean).join(";");
}
