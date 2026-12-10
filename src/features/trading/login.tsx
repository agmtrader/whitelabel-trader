import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  View,
  type DimensionValue,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import { X } from "lucide-react-native";
import { useEmailLogin } from "@/hooks/use-email-login";
import { usePrototype } from "@/features/prototype/context";
import {
  Brand,
  Button,
  IconButton,
  Input,
  PrimaryButton,
  Txt,
  ui,
} from "@/features/prototype/ui";
import { useTrading } from "./context";
import { LoginBackground } from "./login-background";

export function LoginScreen({
  onConnected,
  onClose,
}: {
  onConnected: () => void;
  onClose?: () => void;
}) {
  const { colors, isDark } = usePrototype();
  const trading = useTrading();
  const insets = useSafeAreaInsets();
  const login = useEmailLogin();
  const connecting = trading.status === "connecting";
  const busy = connecting || login.sending;
  const verifying = Boolean(login.challengeId);
  const canSubmit =
    trading.signedIn ||
    (verifying ? login.canVerify : Boolean(login.username.trim()));
  const error =
    login.error || (trading.signedIn || verifying ? trading.error : null);
  const dismiss = () => {
    if (busy) return;
    login.reset();
    onClose?.();
  };
  const requestCode = () => {
    trading.clearError();
    return login.requestCode();
  };
  const submit = async () => {
    if (busy || !canSubmit) return;
    if (!trading.signedIn && !verifying) {
      await requestCode();
      return;
    }
    const proof = trading.signedIn
      ? undefined
      : { challengeId: login.challengeId, code: login.code };
    login.setCode("");
    if (await trading.connect(proof)) {
      login.reset();
      onConnected();
    }
  };
  return (
    <View style={{ flex: 1, alignItems: "center", backgroundColor: colors.bg }}>
      <View
        style={{
          width: "100%",
          maxWidth: 430,
          flex: 1,
          height:
            Platform.OS === "web" ? ("100dvh" as DimensionValue) : undefined,
          overflow: "hidden",
          backgroundColor: colors.bg,
        }}
      >
        <StatusBar style={isDark ? "light" : "dark"} />
        <LoginBackground />
        <View
          style={{
            alignItems: "flex-end",
            paddingTop: Math.max(16, insets.top),
            paddingHorizontal: 20,
          }}
        >
          {onClose && (
            <IconButton
              icon={X}
              label="Cerrar inicio de sesión"
              onPress={dismiss}
            />
          )}
        </View>
        <KeyboardAvoidingView
          behavior={Platform.OS === "ios" ? "padding" : undefined}
          style={{ flex: 1 }}
        >
          <ScrollView
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{
              flexGrow: 1,
              justifyContent: "center",
              alignItems: "center",
              padding: 24,
              paddingBottom: Math.max(48, insets.bottom + 24),
            }}
          >
            <View
              style={{
                width: "100%",
                maxWidth: 380,
                gap: 24,
              }}
            >
              <View style={{ alignItems: "center", gap: 28 }}>
                <Brand wordmark size={72} />
                <View style={{ alignItems: "center", gap: 8 }}>
                  <Txt size={24} weight={700} style={{ textAlign: "center" }}>
                    {trading.signedIn
                      ? "Reconectá tu cuenta"
                      : verifying
                        ? "Revisá tu correo"
                        : "Ingresá a tu cuenta"}
                  </Txt>
                  <Txt
                    size={13}
                    color={colors.secondary}
                    style={{ textAlign: "center" }}
                  >
                    {trading.signedIn
                      ? "Volvé a conectar tu cuenta vinculada de IBKR."
                      : verifying
                        ? "Si tu usuario está registrado, recibirás un código de 6 dígitos en el correo asociado."
                        : "Usá tu usuario de Interactive Brokers para continuar."}
                  </Txt>
                </View>
              </View>
              <View style={{ gap: 12 }}>
                {!trading.signedIn && (
                  <View style={{ gap: 8 }}>
                    <Txt size={12} weight={600} color={colors.secondary}>
                      {verifying ? "Código de verificación" : "Usuario IBKR"}
                    </Txt>
                    <Input
                      key={verifying ? "code" : "username"}
                      accessibilityLabel={
                        verifying
                          ? "Código de inicio de sesión"
                          : "Usuario IBKR"
                      }
                      placeholder={verifying ? "000000" : "Tu usuario de IBKR"}
                      keyboardType={verifying ? "number-pad" : "default"}
                      autoComplete={verifying ? "one-time-code" : "username"}
                      textContentType={verifying ? "oneTimeCode" : "username"}
                      autoCapitalize="none"
                      autoCorrect={false}
                      autoFocus={verifying}
                      maxLength={verifying ? 6 : 64}
                      value={verifying ? login.code : login.username}
                      onChangeText={
                        verifying
                          ? (value) => login.setCode(value.replace(/\D/g, ""))
                          : login.setUsername
                      }
                      editable={!busy}
                      returnKeyType="go"
                      onSubmitEditing={() => void submit()}
                      style={[
                        { minHeight: 56, fontSize: 16, borderRadius: 16 },
                        verifying
                          ? {
                              textAlign: "center",
                              fontSize: 24,
                              letterSpacing: 10,
                            }
                          : undefined,
                      ]}
                    />
                  </View>
                )}
                {error && (
                  <View
                    accessibilityRole="alert"
                    accessibilityLiveRegion="polite"
                  >
                    <Txt size={12} color={colors.red}>
                      {error}
                    </Txt>
                  </View>
                )}
                <View
                  accessibilityLiveRegion="polite"
                  style={{ minHeight: 54 }}
                >
                  <PrimaryButton
                    title={
                      connecting
                        ? "Conectando con Interactive Brokers"
                        : login.sending
                          ? "Enviando código…"
                          : trading.signedIn
                            ? "Reconectar"
                            : verifying
                              ? "Verificar y conectar"
                              : "Enviar código"
                    }
                    disabled={busy || !canSubmit}
                    busy={busy}
                    onPress={() => void submit()}
                  />
                </View>
                {!trading.signedIn && verifying && (
                  <View
                    style={[
                      ui.row,
                      {
                        justifyContent: "space-between",
                        flexWrap: "wrap",
                        gap: 8,
                      },
                    ]}
                  >
                    <Button
                      label="Cambiar usuario"
                      disabled={busy}
                      onPress={() => {
                        login.reset();
                        trading.clearError();
                      }}
                      style={{ minHeight: 44, justifyContent: "center" }}
                    >
                      <Txt size={12} color={colors.primaryText}>
                        Cambiar usuario
                      </Txt>
                    </Button>
                    <Button
                      label="Reenviar código"
                      disabled={busy}
                      onPress={() => void requestCode()}
                      style={{ minHeight: 44, justifyContent: "center" }}
                    >
                      <Txt size={12} color={colors.primaryText}>
                        Reenviar código
                      </Txt>
                    </Button>
                  </View>
                )}
              </View>
              <Txt
                size={11}
                color={colors.secondary}
                style={{ textAlign: "center" }}
              >
                Al conectar, IBKR puede cerrar otra sesión de corretaje activa
                con tu usuario.
              </Txt>
            </View>
          </ScrollView>
        </KeyboardAvoidingView>
      </View>
    </View>
  );
}
