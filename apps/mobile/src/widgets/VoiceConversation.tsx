import { Button, Capsule, HStack, Image, Spacer, Text } from "@expo/ui/swift-ui";
import {
  accessibilityElement,
  accessibilityLabel,
  buttonStyle,
  tint,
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
  readonly muteLabel: string;
  readonly endLabel: string;
  readonly title: string;
  readonly status: string;
}

function VoiceConversation(props: VoiceConversationProps): LiveActivityLayout {
  "widget";

  const ink = props.muted ? "#EDB779" : "#91DCD8";
  const wave = (
    <HStack
      spacing={2}
      modifiers={[
        frame({ width: 23, height: 18 }),
        accessibilityElement("ignore"),
        accessibilityLabel(props.status),
      ]}
    >
      {[6, 12, 17, 9, 5].map((height) => (
        <Capsule
          key={height}
          modifiers={[foregroundStyle(ink), frame({ width: 3, height: props.muted ? 3 : height })]}
        />
      ))}
    </HStack>
  );
  const controls = (
    <HStack spacing={10}>
      <Button
        target={props.muted ? "unmute" : "mute"}
        label={props.muteLabel}
        systemImage={props.muted ? "mic.fill" : "mic.slash.fill"}
        modifiers={[buttonStyle("bordered"), tint(ink)]}
      />
      <Button
        target="end"
        label={props.endLabel}
        systemImage="phone.down.fill"
        modifiers={[buttonStyle("bordered"), tint("#FF9A97")]}
      />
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
      {wave}
      {status}
    </HStack>
  );
  return {
    banner,
    bannerSmall: banner,
    compactLeading: logo,
    compactTrailing: wave,
    minimal: wave,
    expandedLeading: (
      <HStack spacing={8}>
        {logo}
        {title}
      </HStack>
    ),
    expandedTrailing: (
      <HStack spacing={6}>
        {wave}
        {status}
      </HStack>
    ),
    expandedCenter: null,
    expandedBottom: controls,
  };
}

export default createLiveActivity<VoiceConversationProps>("VoiceConversation", VoiceConversation);
