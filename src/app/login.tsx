import { Redirect, useRouter } from "expo-router";
import { useTrading } from "@/features/trading/context";
import { LoginScreen } from "@/features/trading/login";

export default function LoginRoute() {
  const router = useRouter();
  const trading = useTrading();
  const goHome = () => router.replace("/app/home");

  if (trading.status === "connected") return <Redirect href="/app/home" />;

  return (
    <LoginScreen
      onConnected={goHome}
      onClose={trading.signedIn ? goHome : undefined}
    />
  );
}
