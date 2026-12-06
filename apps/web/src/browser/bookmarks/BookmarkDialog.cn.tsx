/* oxlint-disable t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs */
import { useId, useState } from "react";

import { useBrowserDefaults } from "~/browser/browserDefaults";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Switch } from "~/components/ui/switch";

import {
  MAX_BOOKMARK_TITLE_CHARS,
  normalizeBookmarkUrl,
  parseBookmarkHostsInput,
  type BrowserBookmark,
} from "./bookmarkLogic.cn";

const FOLLOW_DEFAULT_PROFILE_VALUE = "__follow_default__";

export interface BookmarkFormValue {
  readonly title: string;
  readonly url: string;
  readonly hosts: ReadonlyArray<string>;
  readonly profileId?: string | undefined;
  readonly pinToSidebar: boolean;
}

export function BookmarkDialog(props: {
  readonly bookmark: BrowserBookmark | null;
  readonly busy?: boolean;
  readonly onClose: () => void;
  readonly onSubmit: (value: BookmarkFormValue) => Promise<boolean>;
}) {
  const { bookmark } = props;
  const formId = useId();
  const defaults = useBrowserDefaults();
  const [title, setTitle] = useState(bookmark?.title ?? "");
  const [url, setUrl] = useState(bookmark?.url ?? "");
  const [hostsText, setHostsText] = useState(bookmark ? bookmark.hosts.join(", ") : "");
  const [profileId, setProfileId] = useState(bookmark?.profileId ?? FOLLOW_DEFAULT_PROFILE_VALUE);
  const [pinToSidebar, setPinToSidebar] = useState(bookmark?.pinToSidebar === true);
  const [invalidUrl, setInvalidUrl] = useState(false);
  const [invalidHosts, setInvalidHosts] = useState(false);

  const profileChoices =
    profileId !== FOLLOW_DEFAULT_PROFILE_VALUE &&
    !defaults.profiles.some((profile) => profile.id === profileId)
      ? [...defaults.profiles, { id: profileId, name: profileId, kind: "persistent" as const }]
      : defaults.profiles;

  const submit = async () => {
    const cleanTitle = title.trim();
    const normalizedUrl = normalizeBookmarkUrl(url);
    if (cleanTitle.length === 0 || normalizedUrl === null) {
      setInvalidUrl(normalizedUrl === null);
      return;
    }
    const hosts = parseBookmarkHostsInput(hostsText, normalizedUrl);
    if (hosts === null) {
      setInvalidHosts(true);
      return;
    }
    const saved = await props.onSubmit({
      title: cleanTitle,
      url: normalizedUrl,
      hosts,
      ...(profileId === FOLLOW_DEFAULT_PROFILE_VALUE ? {} : { profileId }),
      pinToSidebar,
    });
    if (saved) props.onClose();
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : props.onClose())}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>{bookmark === null ? "添加书签" : "编辑书签"}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <form
            id={formId}
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <div className="grid gap-1.5">
              <Label htmlFor={`${formId}-title`}>标题</Label>
              <Input
                id={`${formId}-title`}
                value={title}
                maxLength={MAX_BOOKMARK_TITLE_CHARS}
                placeholder="例如：GitHub"
                onChange={(event) => setTitle(event.target.value)}
                autoFocus
              />
            </div>

            <div className="grid gap-1.5">
              <Label htmlFor={`${formId}-url`}>网址</Label>
              <Input
                id={`${formId}-url`}
                placeholder="https://example.com"
                value={url}
                aria-invalid={invalidUrl || undefined}
                onChange={(event) => {
                  setUrl(event.target.value);
                  setInvalidUrl(false);
                }}
              />
              {invalidUrl ? (
                <p className="text-destructive-foreground text-xs">
                  请输入有效的 http:// 或 https:// 网址。
                </p>
              ) : null}
            </div>

            <div className="grid gap-1.5">
              <Label>浏览器配置</Label>
              <Select value={profileId} onValueChange={(value) => value && setProfileId(value)}>
                <SelectTrigger aria-label="浏览器配置">
                  <SelectValue>
                    {(value: string | null) => {
                      if (value === null || value === FOLLOW_DEFAULT_PROFILE_VALUE) {
                        const defaultName =
                          defaults.profiles.find((p) => p.id === defaults.profileId)?.name ??
                          defaults.profileId;
                        return `跟随默认（${defaultName}）`;
                      }
                      return profileChoices.find((profile) => profile.id === value)?.name ?? value;
                    }}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value={FOLLOW_DEFAULT_PROFILE_VALUE}>跟随默认</SelectItem>
                  {profileChoices.map((profile) => (
                    <SelectItem key={profile.id} value={profile.id}>
                      {profile.name}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>

            <div className="grid gap-1.5">
              <Label htmlFor={`${formId}-hosts`}>匹配域名（可选）</Label>
              <Input
                id={`${formId}-hosts`}
                placeholder="留空自动从网址提取，多个用逗号分隔"
                value={hostsText}
                aria-invalid={invalidHosts || undefined}
                onChange={(event) => {
                  setHostsText(event.target.value);
                  setInvalidHosts(false);
                }}
              />
              {invalidHosts ? (
                <p className="text-destructive-foreground text-xs">
                  请输入有效域名（例如 x.com, twitter.com），不要带协议或路径。
                </p>
              ) : null}
            </div>

            <div className="flex items-center justify-between gap-3 pt-1">
              <div className="flex flex-col">
                <Label htmlFor={`${formId}-pin`}>固定到侧栏</Label>
                <span className="text-xs text-muted-foreground">
                  在桌面端左下角显示快捷入口并复用已有同域标签
                </span>
              </div>
              <Switch
                id={`${formId}-pin`}
                checked={pinToSidebar}
                onCheckedChange={(checked) => setPinToSidebar(checked)}
              />
            </div>
          </form>
        </DialogPanel>
        <DialogFooter variant="bare">
          <Button variant="outline" onClick={props.onClose} disabled={props.busy}>
            取消
          </Button>
          <Button
            type="submit"
            form={formId}
            disabled={props.busy || title.trim() === "" || url.trim() === ""}
          >
            {bookmark === null ? "添加" : "保存"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
