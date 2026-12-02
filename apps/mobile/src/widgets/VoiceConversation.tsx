import { HStack, Image, Spacer, Text } from "@expo/ui/swift-ui";
import {
  accessibilityElement,
  accessibilityLabel,
  font,
  foregroundStyle,
  frame,
  lineLimit,
  padding,
  resizable,
} from "@expo/ui/swift-ui/modifiers";
import { createLiveActivity, type LiveActivityLayout } from "expo-widgets";

export interface VoiceConversationProps {
  readonly muted: boolean;
  readonly title: string;
  readonly status: string;
}

function VoiceConversation(props: VoiceConversationProps): LiveActivityLayout {
  "widget";

  const mic = (
    <HStack
      modifiers={[
        frame({ width: 15, height: 16 }),
        foregroundStyle(props.muted ? "#FFB340" : "#52DC90"),
        accessibilityElement("ignore"),
        accessibilityLabel(props.status),
      ]}
    >
      <Image systemName={props.muted ? "mic.slash.fill" : "mic.fill"} modifiers={[resizable()]} />
    </HStack>
  );
  const logo = (
    <HStack modifiers={[frame({ width: 21, height: 14 })]}>
      <Image assetName="T3Mark" modifiers={[resizable()]} />
    </HStack>
  );
  const title = <Text modifiers={[font({ weight: "semibold" }), lineLimit(1)]}>{props.title}</Text>;
  const status = <Text modifiers={[lineLimit(1)]}>{props.status}</Text>;
  const banner = (
    <HStack spacing={9} modifiers={[padding({ all: 14 })]}>
      {logo}
      {title}
      <Spacer minLength={4} />
      {mic}
      {status}
    </HStack>
  );
  return {
    banner,
    bannerSmall: banner,
    compactLeading: logo,
    compactTrailing: mic,
    minimal: mic,
    expandedLeading: (
      <HStack spacing={8}>
        {logo}
        {title}
      </HStack>
    ),
    expandedTrailing: (
      <HStack spacing={6}>
        {mic}
        {status}
      </HStack>
    ),
    expandedCenter: null,
    expandedBottom: null,
  };
}

export default createLiveActivity<VoiceConversationProps>("VoiceConversation", VoiceConversation);
