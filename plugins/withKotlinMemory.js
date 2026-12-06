// Give the Kotlin daemon — where KSP runs — a heap + metaspace budget of its own.
//
// The expo-updates Android module runs KSP (Room) at build time. The KSP task
// executes in the Kotlin daemon, which by default inherits the Gradle daemon's
// JVM args; the SDK 54 template sets
// `org.gradle.jvmargs=-Xmx2048m -XX:MaxMetaspaceSize=512m`. KSP processing
// expo-updates' classpath (coroutines, Room, sqlcipher, okio, ...) needs more
// than 512MB of metaspace, so the build dies with
// `java.lang.OutOfMemoryError: Metaspace` in `:expo-updates:kspReleaseKotlin`.
// On daemon-based CI builds this first presented as an infinite hang: gradle
// kept retrying the failing KSP task against a wedged Kotlin daemon (runs
// 47541573195 / 47563615364, both stuck 3h+).
//
// Set kotlin.daemon.jvmargs explicitly so the Kotlin daemon gets a dedicated
// budget instead of inheriting the Gradle daemon's 512m metaspace cap.
// CI regenerates android/ on every prebuild, so this must live in a config
// plugin rather than the local android/ tree.
const { withGradleProperties } = require("@expo/config-plugins")

const KEY = "kotlin.daemon.jvmargs"
const VALUE = "-Xmx2g -XX:MaxMetaspaceSize=1g"
const COMMENT =
  "Kotlin daemon budget: expo-updates' KSP task OOMs on the template's 512m metaspace (CI 2026-12-05)"

/** Idempotently sets kotlin.daemon.jvmargs in the parsed gradle.properties. */
function setKotlinDaemonJvmArgs(modResults) {
  const i = modResults.findIndex((p) => p.type === "property" && p.key === KEY)
  if (i !== -1) {
    modResults[i].value = VALUE
    return modResults
  }
  modResults.push({ type: "comment", value: COMMENT })
  modResults.push({ type: "property", key: KEY, value: VALUE })
  return modResults
}

module.exports = (config) =>
  withGradleProperties(config, (cfg) => {
    setKotlinDaemonJvmArgs(cfg.modResults)
    return cfg
  })

module.exports.setKotlinDaemonJvmArgs = setKotlinDaemonJvmArgs
module.exports.KEY = KEY
module.exports.VALUE = VALUE
module.exports.COMMENT = COMMENT
