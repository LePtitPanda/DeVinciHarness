"use client";

import { useState, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";
import { ActivityIcon, MessageSquareIcon, PlusIcon, SettingsIcon } from "lucide-react";
import { ActivitySection, useActivity } from "@/components/activity-dock";
import { HostDialog } from "@/components/host-dialog";
import { LhMark } from "@/components/lh-mark";
import { ActionIcon, placedPluginActions } from "@/components/plugin-chrome";
import { usePlugins } from "@/components/plugins";

function RailButton({ label, current, onClick, children }: { label?: string; current?: boolean; onClick: () => void; children: ReactNode }) {
	return <button type="button" aria-label={label} aria-current={current ? "page" : undefined} onClick={onClick}>{children}</button>;
}

/** The touch layout's icon bar: every place in the app, one tap away. */
export function TabletRail({ onLessons, onSettings }: { onLessons: () => void; onSettings: () => void }) {
	const router = useRouter();
	const pathname = usePathname();
	const { manager, snapshot } = usePlugins();
	const { feed } = useActivity();
	const [activity, setActivity] = useState(false);
	const actions = placedPluginActions(snapshot.plugins, { placement: "sidebar", surface: "sidebar" });
	const [, , pluginId, viewId] = pathname.startsWith("/plugins/") ? pathname.split("/") : [];
	const running = Object.values(feed).some(list => Array.isArray(list) && list.length > 0);
	return <nav aria-label="Main" className="lh-rail flex h-dvh shrink-0 flex-col items-center gap-0.5 overflow-y-auto border-r bg-background" data-testid="tablet-rail">
		<RailButton label="Home" current={pathname === "/"} onClick={() => { router.push("/"); }}><LhMark className="size-7" /></RailButton>
		<RailButton onClick={() => { router.push("/"); }}><PlusIcon aria-hidden="true" /><span>New</span></RailButton>
		<RailButton current={pathname.startsWith("/chat/")} onClick={onLessons}><MessageSquareIcon aria-hidden="true" /><span>Lessons</span></RailButton>
		{actions.map(item => {
			// Actions do not name the view they open: a plugin with several has the view in the action's id.
			const alone = actions.filter(other => other.pluginId === item.pluginId).length === 1;
			return <RailButton key={item.key} current={item.pluginId === pluginId && (alone || item.action.id.endsWith(viewId ?? ""))}
				onClick={() => { void manager?.runAction(item.pluginId, item.action, () => ({ placement: "sidebar", surface: "sidebar" })); }}>
				<ActionIcon action={item.action} /><span>{item.action.name}</span>
			</RailButton>;
		})}
		<div className="flex-1" />
		<RailButton current={activity} onClick={() => { setActivity(true); }}>
			<span className="relative"><ActivityIcon aria-hidden="true" />{running && <span className="absolute -right-1 -top-1 size-2.5 rounded-full bg-primary" />}</span><span>Activity</span>
		</RailButton>
		<RailButton onClick={onSettings}><SettingsIcon aria-hidden="true" /><span>Settings</span></RailButton>
		<HostDialog open={activity} onClose={() => { setActivity(false); return "closed"; }} aria-label="Background agents"
			backdropProps={{ className: "fixed inset-0" }}
			frame={<div className="fixed bottom-3 left-[92px] max-h-[70dvh] w-96 overflow-y-auto rounded-2xl border bg-card shadow-xl" data-testid="tablet-activity" />}>
			<ActivitySection />
			{!running && <p className="px-3 pb-4 text-sm text-muted-foreground">Nothing is running.</p>}
		</HostDialog>
	</nav>;
}
