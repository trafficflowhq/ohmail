/**
 * THE START: the page's own ground, from the launch picture until this phone's copy is open, so nothing flashes between
 * the two. An opening that takes unusually long says so once, with the way to the list of servers.
 */
import { router } from "expo-router";
import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";

import { Copy } from "../copy";
import { Button, Txt } from "../ui/base";
import { askDoorAt } from "./door-at";
import { usePageGround } from "./page-ground";

/** Late enough that an ordinary start never sees the line. */
export const START_SLOW_MS = 5_000;

export function Start({ opening }: { opening: boolean }) {
  const ground = usePageGround();
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), START_SLOW_MS);
    return () => clearTimeout(timer);
  }, []);
  const servers = () => {
    askDoorAt("servers");
    router.push("/door");
  };
  return (
    <View style={[styles.ground, { backgroundColor: ground }]}>
      {opening && slow ? (
        <>
          <Txt variant="body">{Copy.startSlow}</Txt>
          <Button label={Copy.startServers} onPress={servers} />
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  ground: { flex: 1, alignItems: "center", justifyContent: "center", gap: 16, padding: 24 },
});
