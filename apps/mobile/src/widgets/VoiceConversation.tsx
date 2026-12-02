import { Button, Capsule, Circle, HStack, Image, Spacer, Text, ZStack } from "@expo/ui/swift-ui";
import {
  accessibilityElement,
  accessibilityLabel,
  buttonStyle,
  contentShape,
  font,
  foregroundStyle,
  frame,
  lineLimit,
  padding,
  shapes,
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
  // Keep the glyphs small while giving each action a full touch target.
  const callControl = (
    target: string,
    label: string,
    symbol: "mic.fill" | "mic.slash.fill" | "phone.down.fill",
    color: string,
  ) => (
    <Button target={target} modifiers={[buttonStyle("plain"), accessibilityLabel(label)]}>
      <ZStack modifiers={[frame({ width: 44, height: 44 }), contentShape(shapes.rectangle())]}>
        <Circle modifiers={[foregroundStyle("#242426"), frame({ width: 30, height: 30 })]} />
        <HStack
          modifiers={[
            frame({
              width: symbol === "phone.down.fill" ? 17 : symbol === "mic.fill" ? 11 : 16,
              height: symbol === "phone.down.fill" ? 7 : 16,
            }),
            foregroundStyle(color),
          ]}
        >
          <Image systemName={symbol} modifiers={[resizable()]} />
        </HStack>
      </ZStack>
    </Button>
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
      <HStack spacing={5} modifiers={[frame({ height: 44 }), padding({ leading: 4 })]}>
        {wave}
        <Text modifiers={[font({ size: 13, weight: "medium" }), lineLimit(1)]}>{props.status}</Text>
      </HStack>
    ),
    expandedTrailing: (
      <HStack spacing={0}>
        {callControl(
          props.muted ? "unmute" : "mute",
          props.muteLabel,
          props.muted ? "mic.slash.fill" : "mic.fill",
          props.muted ? ink : "#F2F2F4",
        )}
        {callControl("end", props.endLabel, "phone.down.fill", "#FF807B")}
      </HStack>
    ),
    expandedCenter: null,
    expandedBottom: null,
  };
}

export default createLiveActivity<VoiceConversationProps>("VoiceConversation", VoiceConversation);
