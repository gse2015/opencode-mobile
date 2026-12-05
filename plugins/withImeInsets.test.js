const assert = require("node:assert/strict")
const test = require("node:test")
const { registerImePackage, removeLegacyInsetsListener, LEGACY_BLOCK, LEGACY_IMPORTS } = require("./withImeInsets")

test("registerImePackage adds the package once, right after the PackageList line", () => {
  const source = [
    "class MainApplication {",
    "  fun getPackages(): List<ReactPackage> =",
    "      PackageList(this).packages.apply {",
    "        // comment",
    "      }",
    "}",
  ].join("\n")
  const result = registerImePackage(source)
  const lines = result.split("\n")
  const i = lines.findIndex((l) => l.includes("PackageList(this).packages.apply {"))
  assert.equal(lines[i + 1].trim(), "add(ImeInsetsPackage())")
  // idempotent
  assert.equal(registerImePackage(result), result)
})

test("registerImePackage throws on unknown template", () => {
  assert.throws(() => registerImePackage("class MainApplication {}"), /Unsupported MainApplication/)
})

test("removeLegacyInsetsListener strips the legacy 15+ padding block and imports", () => {
  const withLegacy =
    "import android.os.Bundle\n" +
    LEGACY_IMPORTS +
    "class MainActivity {\n    super.onCreate(null)\n" +
    LEGACY_BLOCK +
    "  }\n"
  const cleaned = removeLegacyInsetsListener(withLegacy)
  assert.doesNotMatch(cleaned, /VANILLA_ICE_CREAM/)
  assert.doesNotMatch(cleaned, /WindowInsetsCompat/)
  assert.match(cleaned, /import android\.os\.Bundle/)
  assert.match(cleaned, /super\.onCreate\(null\)\n  \}/)
  // idempotent
  assert.equal(removeLegacyInsetsListener(cleaned), cleaned)
})

test("removeLegacyInsetsListener leaves a clean template untouched", () => {
  const clean = "import android.os.Bundle\n\nclass MainActivity {\n    super.onCreate(null)\n  }\n"
  assert.equal(removeLegacyInsetsListener(clean), clean)
})
