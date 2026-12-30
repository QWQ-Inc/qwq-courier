import {
  Webhook,
  MessageSquareText,
  Mail,
  Printer,
  Phone,
  Send,
  Radio,
  FlaskConical,
  Server,
  type LucideIcon,
} from "lucide-react";
import type { MethodKey } from "@/lib/constants";

// 分发方式 / 服务商的小图标：通用通道用线性图标，机器人与云厂商用品牌色字标。
// 纯展示，服务端 / 客户端组件都能用。

type Mark = { icon: LucideIcon; color?: string } | { text: string; bg: string };

const METHOD_MARKS: Record<MethodKey, Mark> = {
  WEBHOOK: { icon: Webhook },
  SMS: { icon: MessageSquareText },
  EMAIL: { icon: Mail },
  WECHAT_MP: { text: "微", bg: "#07c160" },
  FEISHU: { text: "飞", bg: "#3370ff" },
  DINGTALK: { text: "钉", bg: "#1677ff" },
  WECOM: { text: "企", bg: "#2b7ae8" },
  TELEGRAM: { icon: Send, color: "#229ed9" },
  PHOTON: { icon: Radio },
  FAX: { icon: Printer },
  VOICE: { icon: Phone },
};

const PROVIDER_MARKS: Record<string, Mark> = {
  VOLC: { text: "火", bg: "#1664ff" },
  ALIYUN: { text: "阿", bg: "#ff6a00" },
  TENCENT: { text: "腾", bg: "#0052d9" },
  SMTP: { icon: Mail },
  ZEABUR_EMAIL: { text: "Z", bg: "#6c5ce7" },
  MOCK_FAX: { icon: FlaskConical },
  TELNYX_FAX: { text: "T", bg: "#00c08b" },
  ASTERISK_FAX: { icon: Server },
  PHOTON_VOICE: { icon: Phone },
};

function Render({ mark, size }: { mark: Mark; size: number }) {
  if ("icon" in mark) {
    const Icon = mark.icon;
    return (
      <Icon
        style={{ width: Math.round(size * 0.85), height: Math.round(size * 0.85), color: mark.color }}
        aria-hidden
      />
    );
  }
  return (
    <span
      aria-hidden
      className="inline-flex items-center justify-center rounded font-semibold text-white"
      style={{ width: size, height: size, background: mark.bg, fontSize: Math.round(size * 0.6) }}
    >
      {mark.text}
    </span>
  );
}

export function MethodMark({ method, size = 18 }: { method: string; size?: number }) {
  const mark = METHOD_MARKS[method as MethodKey] ?? { icon: Webhook };
  return <Render mark={mark} size={size} />;
}

/** 服务商图标；没有单独设计的服务商沿用所属分发方式的图标 */
export function ProviderMark({ provider, method, size = 18 }: { provider: string; method?: string; size?: number }) {
  const mark = PROVIDER_MARKS[provider] ?? METHOD_MARKS[(method ?? provider) as MethodKey] ?? { icon: Webhook };
  return <Render mark={mark} size={size} />;
}
