import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, View } from "react-native";
import { Check } from "lucide-react-native";
import { fetchWatchlistDetail, type WatchlistDetail } from "@/lib/api";
import { usePrototype } from "@/features/prototype/context";
import {
  Button,
  Label,
  PrimaryButton,
  Section,
  Txt,
  ui,
} from "@/features/prototype/ui";
import { useTrading } from "./context";

export function AddToWatchlist({ conid }: { conid: string }) {
  const { colors } = usePrototype();
  const { watchlists, watchlistId, addToWatchlist, handleApiError } =
    useTrading();
  const lists = watchlists.filter((list) => list.editable);
  const [open, setOpen] = useState(false);
  const [targetId, setTargetId] = useState("");
  const [detail, setDetail] = useState<WatchlistDetail | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const active = useRef(true);
  const submitting = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  useEffect(() => {
    if (!open || !targetId) return;
    let cancelled = false;
    fetchWatchlistDetail(targetId)
      .then((result) => {
        if (!cancelled) setDetail(result);
      })
      .catch((caught) => {
        if (!cancelled) setError(handleApiError(caught));
      });
    return () => {
      cancelled = true;
    };
  }, [open, targetId, handleApiError]);
  const alreadyPresent = detail?.instruments.some(
    (item) => item.conid === conid,
  );
  const target = lists.find((list) => list.id === targetId);
  const save = async () => {
    if (!target || !detail || alreadyPresent || submitting.current) return;
    submitting.current = true;
    setSaving(true);
    setError(null);
    try {
      const result = await addToWatchlist(target.id, conid);
      if (!active.current || !result) return;
      setMessage(
        result.alreadyPresent
          ? `Ya está en ${result.watchlist.name}.`
          : `Agregado a ${result.watchlist.name}.`,
      );
      setOpen(false);
    } catch (caught) {
      if (active.current)
        setError(
          caught instanceof Error
            ? caught.message
            : "No se pudo agregar a la lista.",
        );
    } finally {
      submitting.current = false;
      if (active.current) setSaving(false);
    }
  };
  return (
    <View style={{ marginTop: 16, gap: 8 }}>
      {!open ? (
        <PrimaryButton
          title="Agregar a mi lista"
          secondary
          disabled={!lists.length}
          onPress={() => {
            setTargetId(
              lists.find((list) => list.id === watchlistId)?.id ??
                lists[0]?.id ??
                "",
            );
            setDetail(null);
            setMessage(null);
            setError(null);
            setOpen(true);
          }}
        />
      ) : (
        <Section style={{ padding: 16, gap: 12 }}>
          <Label>ELEGÍ UNA LISTA</Label>
          {lists.map((list) => (
            <Button
              key={list.id}
              label={list.name}
              selected={list.id === targetId}
              disabled={saving}
              onPress={() => {
                if (targetId !== list.id) {
                  setDetail(null);
                  setError(null);
                  setTargetId(list.id);
                }
              }}
              style={[ui.row, { paddingVertical: 12, gap: 12 }]}
            >
              <Txt
                style={{ flex: 1 }}
                weight={list.id === targetId ? 700 : 400}
              >
                {list.name}
              </Txt>
              {list.id === targetId && (
                <Check size={18} color={colors.primary} />
              )}
            </Button>
          ))}
          {!detail && !error && <ActivityIndicator color={colors.primary} />}
          {error && (
            <Txt size={12} color={colors.red}>
              {error}
            </Txt>
          )}
          <PrimaryButton
            title={
              saving
                ? "Agregando…"
                : alreadyPresent
                  ? "Ya está en esta lista"
                  : "Agregar a esta lista"
            }
            disabled={saving || !target || !detail || alreadyPresent}
            onPress={() => void save()}
          />
          <PrimaryButton
            title="Cerrar"
            secondary
            disabled={saving}
            onPress={() => setOpen(false)}
          />
        </Section>
      )}
      {!lists.length && (
        <Txt size={12} color={colors.secondary}>
          No hay listas disponibles para editar.
        </Txt>
      )}
      <View accessibilityLiveRegion="polite">
        {message && (
          <Txt size={12} color={colors.green}>
            {message}
          </Txt>
        )}
      </View>
    </View>
  );
}
