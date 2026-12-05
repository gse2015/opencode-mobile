import { useState } from "react"
import {
  Modal,
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ActivityIndicator,
  Alert,
  StyleSheet,
  useColorScheme,
} from "react-native"
import { setStringAsync as setClipboardStringAsync } from "expo-clipboard"
import { Ionicons } from "@expo/vector-icons"
import { useTranslation } from "react-i18next"
import { useConnections } from "../stores/connections"
import { useSettings } from "../stores/settings"
import { createBackup, parseBackup, BackupError, MIN_PASSPHRASE_LEN, type BackupPayload } from "../lib/backup"
import { CURRENT_VERSION } from "../lib/app-version"
import type { ServerConnection } from "../lib/types"
import type { Settings } from "../stores/settings"

interface ModalProps {
  visible: boolean
  onClose: () => void
}

function errorText(code: BackupError["code"], t: (k: string) => string): string {
  if (code === "short-passphrase") return t("settings.backup.errorShortPass")
  if (code === "bad-passphrase") return t("settings.backup.errorPassphrase")
  return t("settings.backup.errorInvalid")
}

function ModalShell({ visible, onClose, title, children }: ModalProps & { title: string; children: React.ReactNode }) {
  const isDark = useColorScheme() === "dark"
  return (
    <Modal transparent visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={[styles.card, isDark && styles.cardDark]}>
          <View style={styles.header}>
            <Text style={[styles.title, isDark && styles.textDark]}>{title}</Text>
            <TouchableOpacity onPress={onClose} hitSlop={12} accessibilityRole="button">
              <Ionicons name="close" size={22} color={isDark ? "#94a3b8" : "#475569"} />
            </TouchableOpacity>
          </View>
          {children}
        </View>
      </View>
    </Modal>
  )
}

// Export: choose a passphrase -> one encrypted string to store/carry.
export function ExportBackupModal({ visible, onClose }: ModalProps) {
  const { t } = useTranslation()
  const isDark = useColorScheme() === "dark"
  const [pass, setPass] = useState("")
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const close = () => {
    setResult(null)
    setPass("")
    setCopied(false)
    setError(null)
    onClose()
  }

  const generate = async () => {
    if (pass.length < MIN_PASSPHRASE_LEN || busy) return
    setBusy(true)
    setError(null)
    try {
      const conn = await useConnections.getState().exportBackupData()
      const settings = useSettings.getState().exportData()
      const payload: BackupPayload = {
        kind: "opencode-mobile-backup",
        format: 1,
        exportedAt: new Date().toISOString(),
        appVersion: CURRENT_VERSION,
        connections: conn.connections,
        passwords: conn.passwords,
        settings,
        recentDirectories: conn.recentDirectories,
      }
      setResult(createBackup(payload, pass))
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const copy = async () => {
    if (!result) return
    await setClipboardStringAsync(result)
    setCopied(true)
  }

  return (
    <ModalShell visible={visible} onClose={close} title={t("settings.backup.export")}>
      {result === null ? (
        <>
          <Text style={[styles.label, isDark && styles.textMuted]}>{t("settings.backup.passphrase")}</Text>
          <TextInput
            style={[styles.input, isDark && styles.inputDark]}
            value={pass}
            onChangeText={setPass}
            secureTextEntry
            placeholder={t("settings.backup.passphraseHint")}
            placeholderTextColor={isDark ? "#475569" : "#94a3b8"}
            autoCapitalize="none"
          />
          {error && <Text style={styles.error}>{error}</Text>}
          <TouchableOpacity
            style={[styles.primaryButton, pass.length < MIN_PASSPHRASE_LEN && styles.buttonDisabled]}
            onPress={() => void generate()}
            disabled={pass.length < MIN_PASSPHRASE_LEN || busy}
            accessibilityRole="button"
          >
            {busy ? (
              <ActivityIndicator color="#052e16" />
            ) : (
              <Text style={styles.primaryButtonText}>{t("settings.backup.generate")}</Text>
            )}
          </TouchableOpacity>
        </>
      ) : (
        <>
          <Text style={[styles.label, isDark && styles.textMuted]}>{t("settings.backup.resultHint")}</Text>
          <TextInput
            style={[styles.input, styles.resultInput, isDark && styles.inputDark]}
            value={result}
            editable={false}
            multiline
            numberOfLines={6}
            selectTextOnFocus
          />
          <TouchableOpacity style={styles.primaryButton} onPress={() => void copy()} accessibilityRole="button">
            <Text style={styles.primaryButtonText}>
              {copied ? t("settings.backup.copied") : t("settings.backup.copy")}
            </Text>
          </TouchableOpacity>
        </>
      )}
    </ModalShell>
  )
}

// Import: paste the backup string + passphrase -> confirm -> restore.
export function ImportBackupModal({ visible, onClose }: ModalProps) {
  const { t } = useTranslation()
  const isDark = useColorScheme() === "dark"
  const [text, setText] = useState("")
  const [pass, setPass] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)

  const close = () => {
    setText("")
    setPass("")
    setError(null)
    setDone(false)
    onClose()
  }

  const doImport = () => {
    if (!text.trim() || pass.length < MIN_PASSPHRASE_LEN || busy) return
    let payload: BackupPayload
    try {
      payload = parseBackup(text, pass)
    } catch (e) {
      if (e instanceof BackupError) setError(errorText(e.code, t))
      else setError(String(e))
      return
    }
    Alert.alert(t("settings.backup.confirmTitle"), t("settings.backup.confirmMessage"), [
      { text: t("common.cancel"), style: "cancel" },
      {
        text: t("settings.backup.importButton"),
        onPress: async () => {
          setBusy(true)
          await useConnections.getState().importBackupData({
            connections: payload.connections as ServerConnection[],
            passwords: payload.passwords,
            recentDirectories: payload.recentDirectories,
          })
          await useSettings.getState().importData(payload.settings as Partial<Settings>)
          setBusy(false)
          setDone(true)
        },
      },
    ])
  }

  return (
    <ModalShell visible={visible} onClose={close} title={t("settings.backup.import")}>
      {done ? (
        <Text style={[styles.label, isDark && styles.textMuted]}>{t("settings.backup.success")}</Text>
      ) : (
        <>
          <Text style={[styles.label, isDark && styles.textMuted]}>{t("settings.backup.pasteLabel")}</Text>
          <TextInput
            style={[styles.input, styles.pasteInput, isDark && styles.inputDark]}
            value={text}
            onChangeText={setText}
            multiline
            numberOfLines={4}
            placeholder="OCMB1...."
            placeholderTextColor={isDark ? "#475569" : "#94a3b8"}
            autoCapitalize="none"
            autoCorrect={false}
          />
          <Text style={[styles.label, isDark && styles.textMuted]}>{t("settings.backup.passphrase")}</Text>
          <TextInput
            style={[styles.input, isDark && styles.inputDark]}
            value={pass}
            onChangeText={setPass}
            secureTextEntry
            placeholder={t("settings.backup.passphraseHint")}
            placeholderTextColor={isDark ? "#475569" : "#94a3b8"}
            autoCapitalize="none"
          />
          {error && <Text style={styles.error}>{error}</Text>}
          <TouchableOpacity
            style={[styles.primaryButton, (!text.trim() || pass.length < MIN_PASSPHRASE_LEN) && styles.buttonDisabled]}
            onPress={doImport}
            disabled={!text.trim() || pass.length < MIN_PASSPHRASE_LEN || busy}
            accessibilityRole="button"
          >
            {busy ? <ActivityIndicator color="#052e16" /> : <Text style={styles.primaryButtonText}>{t("settings.backup.importButton")}</Text>}
          </TouchableOpacity>
        </>
      )}
    </ModalShell>
  )
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.55)",
    justifyContent: "flex-end",
  },
  card: {
    backgroundColor: "#ffffff",
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    padding: 20,
    maxHeight: "85%",
  },
  cardDark: {
    backgroundColor: "#111827",
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 16,
  },
  title: {
    fontSize: 17,
    fontWeight: "700",
    color: "#0a0a0a",
  },
  textDark: {
    color: "#f8fafc",
  },
  textMuted: {
    color: "#64748b",
  },
  label: {
    fontSize: 13,
    fontWeight: "600",
    color: "#334155",
    marginBottom: 6,
    marginTop: 10,
  },
  input: {
    borderWidth: 1,
    borderColor: "#cbd5e1",
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
    color: "#0a0a0a",
    backgroundColor: "#f8fafc",
  },
  inputDark: {
    borderColor: "#334155",
    color: "#f8fafc",
    backgroundColor: "#0f172a",
  },
  resultInput: {
    height: 140,
    textAlignVertical: "top",
  },
  pasteInput: {
    height: 110,
    textAlignVertical: "top",
  },
  error: {
    color: "#ef4444",
    fontSize: 13,
    marginTop: 8,
  },
  primaryButton: {
    marginTop: 16,
    borderRadius: 10,
    backgroundColor: "#22c55e",
    paddingVertical: 12,
    alignItems: "center",
  },
  primaryButtonText: {
    color: "#052e16",
    fontSize: 15,
    fontWeight: "700",
  },
  buttonDisabled: {
    opacity: 0.45,
  },
})
