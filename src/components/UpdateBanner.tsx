import { View, Text, TouchableOpacity, ActivityIndicator, StyleSheet } from "react-native"
import { useTranslation } from "react-i18next"
import { useUpdates } from "../stores/updates"

/**
 * App-wide "new JS update available" banner, rendered above the root Stack in
 * _layout.tsx. Appears only after an update check (boot + Settings) finds a
 * newer JS bundle on the update server. Tapping it downloads the bundle and
 * reloads the JS runtime — no APK install, data untouched.
 *
 * A single dark style for both color schemes: it is transient chrome, not
 * themed content.
 */
export function UpdateBanner() {
  const { status, version, install } = useUpdates()
  const { t } = useTranslation()

  if (status !== "available" && status !== "downloading") return null

  return (
    <View style={styles.bar}>
      <Text style={styles.text} numberOfLines={2}>
        {status === "downloading"
          ? t("updateBanner.downloading")
          : version
            ? t("updateBanner.titleVersion", { version })
            : t("updateBanner.title")}
      </Text>
      {status === "downloading" ? (
        <ActivityIndicator size="small" color="#4ade80" />
      ) : (
        <TouchableOpacity onPress={() => void install()} style={styles.button} hitSlop={8} accessibilityRole="button">
          <Text style={styles.buttonText}>{t("updateBanner.update")}</Text>
        </TouchableOpacity>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  bar: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    zIndex: 90,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 10,
    backgroundColor: "#1e293b",
    borderBottomLeftRadius: 12,
    borderBottomRightRadius: 12,
    elevation: 8,
    shadowColor: "#000000",
    shadowOpacity: 0.3,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
  },
  text: {
    flex: 1,
    color: "#f8fafc",
    fontSize: 14,
    fontWeight: "500",
  },
  button: {
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: "#22c55e",
  },
  buttonText: {
    color: "#052e16",
    fontSize: 14,
    fontWeight: "700",
  },
})
