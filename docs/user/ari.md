# Ari

Settings → Ari holds the switches for the Ari features (merge shout, thread flags, flag sections, the Relay section, team threads, Ari Library links, the menu bar) and shows the Ari CLI account and relay health on each connected server host. On mobile, open the environment in Settings to see its Ari agent host panel. Fix commands run on the named server, including when you connect remotely. Reading this information requires the `ari:read` permission; guest thread access does not include it.

A quiet sidebar dot appears when relay delivery needs attention or messages are held. Held messages on your current environment open the Ari relay site; other environments open their settings. Unbound held messages appear only in the hub’s account-wide list until Ari binds them to an environment. Approval and trust decisions stay on the Ari site. Held messages show senders only.

Threads containing an Ari relay marker show the sender in a badge. In the web and desktop apps, a thread that a relay message started carries the `relay` tag and a relay icon in the sidebar, and sits in a Relay section there, apart from the threads you started; threads started before this was added do not. A relay thread that waits for your approval or answer, or that failed, shows with your own threads until that is dealt with. One you write in yourself stays with your own threads, and one you pin, snooze or settle goes where those go. Settings → Ari → Relay section turns the section off; the icon stays. Folders have no Relay section. The marker is message text and can be forged; the badge, the icon and the section do not verify identity or grant permissions.

## Menu bar (macOS)

The desktop app on macOS shows Ari in the menu bar while it runs, also with its window closed. A yellow dot appears next to it when relay messages arrive, and a red dot when relay delivery on this Mac needs attention; opening the menu clears new messages. Each new message, failed send and delivery problem also shows a notification.

The menu starts with this Mac's unsettled threads, grouped by project. It shows up to 5 per project and 20 in all, with threads waiting on you first. The dot is amber for a pending approval or question, red for an unseen failure, green for an unseen completion, and blue while the thread is working. Snoozed threads stay hidden until they wake. Click a thread to open it and bring the app forward. The list shows threads from this Mac.

Click a message, in the menu or its notification, to open the thread it was delivered to. A message not delivered yet opens on the Ari relay site, as does the notification of a failed send. A delivery problem opens Settings → Ari, which shows the fix command.

**Bring Thread to Front…** in the menu, or ⌘⌥⇧/ from any app, opens thread search in Ari Code. **Quit Ari Code** quits the app completely. Settings → Ari → Menu bar removes the item and frees the shortcut.

## Thread flags

Right-click a thread in the sidebar and flag it as urgent, later, or working; a flagged thread shows the flag's icon. In the web and desktop apps, threads in the active list are grouped under Urgent, In progress, Other (unflagged) and Later headers, in that order, so Later sits last, and each flagged row carries a rail in the flag's colour. The headers show only while an active thread is flagged, and order within a group stays as it was. Click a header to fold its group; the open thread stays visible, and the browser remembers what you folded. Pinned threads and threads in the Working section keep their place and show only the rail. Folders keep their own grouping and show no flag headers. Settings → Ari → Flag sections turns the grouping and the rail off and leaves the icon; Settings → Ari → Thread flags turns flags off altogether.

## Sharing a thread and handing one over

Ask your agent to send a relay question with this thread, and the teammate's agent can read your thread's transcript to answer it. The message shows a Shared thread line with the thread's title; the teammate can also read it on the Ari relay site through the conversation link.

To hand work over, choose Hand over… from a thread's menu (right-click it in the sidebar, or open its menu from the thread title), name the teammate, and send. Your agent sends a handoff with this thread, its branch and its pull request; the branch has to be pushed first. To ask for a teammate's thread instead, click it in the Team section and choose Ask to take over…. A handoff always waits for the teammate to approve it on the Ari site. Their new thread then starts in a new worktree of their project on that branch, reads up, says where the work stands, and changes nothing until they tell it to. When no checkout of the repository is found on their machine, the thread says so and asks where to work.

## Team threads

Your threads are private. You can show one to your team so teammates know what you are working on: right-click it in the sidebar, or open its menu from the thread title, and choose Show to team. Choose Hide from team to take it off the list; that takes effect at once. A thread you show carries a people icon in the sidebar and a Team badge next to its title. Nothing is shown unless you choose it, and there is no way to show all your threads at once.

For a shown thread, the team sees only its title, project, branch, pull request link, whether its agent is working or idle, and when that last changed. They never see messages, and an agent waiting for your approval or answer, or one that stopped with an error, reads as idle. Archiving or deleting a thread hides it too. Your threads are listed through the Ari account signed in on the machine that runs them, and drop off the list about 15 minutes after that machine goes offline or its T3 Code stops.

In the web and desktop apps, the Team section at the bottom of the sidebar lists the threads your teammates show, grouped by person. Click one to ask that teammate's agent about it or to take it over (a new thread opens with the request started in the composer; finish it and send it yourself), open its pull request, or copy its title. The section stays hidden when nobody shows anything or Ari on the server host is missing, signed out, or too old for team threads; `ari update` adds support. Settings → Ari → Team threads is a setting of the machine that runs the threads. Turning it off takes that machine's threads off the team's list at once, hides the section and the Show to team action, and lists nothing until you turn it back on; threads you marked are listed again then.

## Inviting a teammate to a thread

To let a teammate follow one thread, create a [guest link](./guest-links.md) for it, pick the teammate under the link, and choose **Send**. The link goes straight to them through Ari, never through an agent, and the dialog says whether it arrived. Sending to the same person again replaces their earlier invite. Stopping the share, creating a new link, archiving or deleting the thread, or someone joining with the link withdraws the invites you sent for it while T3 Code runs; otherwise an invite lasts until the link expires.

Invites sent to you show at the top of the Team section with the thread's title and who sent them. **Join** opens the guest page in your browser with your name filled in; you still choose Join there. **Dismiss** removes the invite. To ask for an invite, click a teammate's thread in the Team section and choose **Ask to join…**; a new thread opens with the request started in the composer, and nothing is sent until you send it. Invites are part of Team threads: with it off on a machine, its dialog has no picker and its Team section shows no invites. They also need an `ari` that supports them; `ari update` adds it.
