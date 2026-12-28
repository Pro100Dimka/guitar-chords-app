// src/router/tabs.tsx
import MaterialCommunityIcons from "react-native-vector-icons/MaterialCommunityIcons";
import React from "react";
import { StyleSheet, useWindowDimensions, View } from "react-native";
import {
  SafeAreaView,
  useSafeAreaInsets
} from "react-native-safe-area-context";
import screens from "../screens";
import {
  BottomTabBar,
  createBottomTabNavigator,
  type BottomTabBarButtonProps
} from "@react-navigation/bottom-tabs";
import { PlatformPressable } from "@react-navigation/elements";
import palette from "../theme/palette";
import { useTranslation } from "react-i18next";
import { usePreferences } from "@/components/preferences";
import Text from "../components/styled-text";

const Tab = createBottomTabNavigator();
const getMetronome = () => require("../screens/metronome").default;
const metronomeRoute = "Metronome";
const usesGuitarSurface = (route: string) =>
  route === "play" || route === "tuner";

// Focus changes affect the safe area, not the navigator configuration.
function TabSurface({ children }: React.PropsWithChildren) {
  const fullBleed = usePreferences((state) => usesGuitarSurface(state.tab));
  return (
    <SafeAreaView
      edges={fullBleed ? ["left", "right"] : ["top", "left", "right"]}
      style={[layout.container, fullBleed && layout.guitarSurface]}
    >
      {children}
    </SafeAreaView>
  );
}

const TabLayout = () => {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const { fontScale, width } = useWindowDimensions();
  const compact = width - insets.left - insets.right < 360;
  const labelLines = fontScale > (compact ? 1.15 : 1.3) ? 2 : 1;
  const labelHeight = 16 * labelLines * Math.min(fontScale, 1.3);
  const initialRoute = React.useRef(usePreferences.getState().tab).current;
  return (
    <TabSurface>
      <Tab.Navigator
        detachInactiveScreens
        initialRouteName={initialRoute}
        tabBar={(props) => {
          const { routes, index } = props.state;
          const focused = routes[index];
          const visible = routes.filter(
            (route) => route.name !== metronomeRoute
          );
          const play = visible.find((route) => route.name === "play");
          if (focused.name !== metronomeRoute || !play) {
            return (
              <BottomTabBar
                {...props}
                state={{
                  ...props.state,
                  routes: visible,
                  index: visible.indexOf(focused)
                }}
              />
            );
          }
          const descriptor = props.descriptors[play.key];
          return (
            <BottomTabBar
              {...props}
              state={{
                ...props.state,
                routes: visible,
                index: visible.indexOf(play)
              }}
              descriptors={{
                ...props.descriptors,
                [play.key]: {
                  ...descriptor,
                  options: {
                    ...descriptor.options,
                    tabBarStyle:
                      props.descriptors[focused.key].options.tabBarStyle
                  }
                }
              }}
            />
          );
        }}
        screenListeners={({ route }) => ({
          focus: () => {
            const tab = route.name === metronomeRoute ? "play" : route.name;
            usePreferences.getState().update({ tab });
          }
        })}
        screenOptions={({ route }) => {
          const icon = screens?.[route.name as keyof typeof screens]?.icon;
          return {
            headerShown: false,
            freezeOnBlur: !["tuner", "play"].includes(route.name),
            tabBarLabelPosition: "below-icon",
            tabBarActiveBackgroundColor: palette.glass.cell,
            tabBarButton: (props: BottomTabBarButtonProps) => (
              <PlatformPressable
                {...props}
                style={[props.style, layout.tabButton]}
              />
            ),
            tabBarItemStyle: {
              marginHorizontal: compact ? 1 : 3,
              marginTop: 5,
              marginBottom: 5,
              paddingVertical: 0,
              borderRadius: 14,
              overflow: "hidden"
            },
            tabBarIcon: ({ color, size }) => (
              <MaterialCommunityIcons name={icon} size={size} color={color} />
            ),
            ...styles,
            tabBarStyle: {
              ...styles.tabBarStyle,
              ...(usesGuitarSurface(route.name)
                ? {
                    position: "absolute" as const,
                    backgroundColor: palette.playPanel.navigation
                  }
                : {}),
              height: 48 + labelHeight + insets.bottom
            }
          };
        }}
      >
        {Object.entries(screens).map(([name, screen]) => {
          const title = t(screen.title ?? name);
          return (
            <Tab.Screen
              key={name}
              name={name}
              getComponent={screen.getComponent}
              listeners={({ navigation }) => ({
                tabPress: () => {
                  const state = navigation.getState();
                  if (
                    name === "play" &&
                    state.routes[state.index]?.name === metronomeRoute
                  ) {
                    navigation.navigate("play");
                  }
                }
              })}
              options={{
                title,
                tabBarButtonTestID: `tab-${name}`,
                tabBarLabel: ({ color }) => (
                  <View style={[layout.tabLabelSlot, { height: labelHeight }]}>
                    <Text
                      numberOfLines={/\s/.test(title) ? labelLines : 1}
                      maxFontSizeMultiplier={1.3}
                      adjustsFontSizeToFit
                      minimumFontScale={compact ? 0.65 : 0.75}
                      style={[
                        layout.tabLabel,
                        compact && layout.compactTabLabel,
                        { color }
                      ]}
                    >
                      {title}
                    </Text>
                  </View>
                ),
                lazy: true
              }}
            />
          );
        })}
        <Tab.Screen
          name={metronomeRoute}
          getComponent={getMetronome}
          options={{ tabBarButton: () => null, freezeOnBlur: false }}
        />
      </Tab.Navigator>
    </TabSurface>
  );
};
const styles = {
  sceneStyle: { backgroundColor: palette.colors.transparent },
  tabBarStyle: {
    backgroundColor: palette.glass.header,
    borderTopColor: palette.glass.edge,
    elevation: 0
  },
  tabBarActiveTintColor: palette.glass.accent,
  tabBarInactiveTintColor: palette.chromatic.muted
};
const layout = StyleSheet.create({
  container: { flex: 1 },
  guitarSurface: { backgroundColor: palette.paper.background },
  tabButton: {
    borderRadius: 14,
    paddingHorizontal: 0,
    paddingVertical: 4,
    justifyContent: "center",
    gap: 2
  },
  tabLabelSlot: { width: "100%", justifyContent: "center" },
  tabLabel: {
    width: "100%",
    paddingHorizontal: 2,
    fontSize: 10,
    lineHeight: 16,
    fontWeight: "600",
    textAlign: "center"
  },
  compactTabLabel: { paddingHorizontal: 0 }
});

export default TabLayout;
