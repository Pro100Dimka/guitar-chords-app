import { StyleSheet } from "react-native";

export { default as pageBackground } from "../../assets/images/gold-background.webp";

// The original artwork includes a decorative frame around its edges.
export const pageBackgroundImageStyle = StyleSheet.create({
  crop: { transform: [{ scale: 1.04 }] }
}).crop;
