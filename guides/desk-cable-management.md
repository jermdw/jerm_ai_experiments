# Desk Cable Management Guide (Under-Desk UPS Edition)

A clean desk setup comes from routing and fastening cables carefully, not from hiding them. This guide covers what to do after the first two steps are done: every cable has a printed label, and unused cables are gone. The GoldenMate UPS is mounted under the desk and powers the network gear (fiber ONT / AT&T gateway, Google Wifi), and the rest of the desk is built around it.

---

## The Goal

Aim for these four outcomes:

1. **Nothing touches the floor** except one power cord to the wall (and the fiber or Ethernet run, if it comes from the wall).
2. **Every cable can be followed by eye** from one end to the other without unplugging anything.
3. **You can swap any one device without cutting a zip tie** or pulling out every other cable.
4. **If the power goes out, the internet stays up** for as long as the UPS battery lasts.

---

## 1. Plan the Layout

### Split power and data

Pick a side and keep it the same everywhere:

![Top view of a desk: power runs along the back edge, data runs a few inches forward, they cross at right angles, and both meet at a spine on the back-left leg](images/desk-cable-management/desk-layout-top-view.svg)

- **Power runs along the back edge** of the desk (the UPS plus any power strip).
- **Data runs along a separate path** (Ethernet, USB, display cables) a few inches forward, or on the opposite side of the tray.
- **Where power and data must cross, cross them at a right angle.** Running them side by side over long distances is the classic way to pick up noise on audio cables and older USB, and it also makes them harder to trace.

### Pick a "spine"

Choose one point where everything goes down from the desk to the floor or wall, usually a desk leg. One neat bundle down a leg looks deliberate. Five cables hanging loose look messy even when each one is labeled.

---

## 2. Power: Get the UPS Right

### Know which outlets do what

Most UPS units, including GoldenMate's, have two kinds of outlets. Check the labels on yours:

![Wall outlet to UPS. Battery + surge outlets feed the fiber ONT / AT&T gateway, Google Wifi and network switch, which stay on in an outage. A surge-only outlet feeds the desk power strip, which powers monitors and chargers that turn off in an outage](images/desk-cable-management/power-topology.svg)

| Outlet type | What it does | Plug in |
|---|---|---|
| **Battery backup + surge** | Keeps running on battery during an outage | ONT / fiber gateway, Google Wifi router, network switch, and anything else that keeps the internet up |
| **Surge only** | Protected from spikes, but **turns off** when the power fails | Monitors, desk lamp, speakers, phone chargers |

Put **only what actually needs to stay on** on the battery outlets. Every extra watt there cuts runtime. A fiber gateway plus a mesh router typically use 15–30 W together, so a modest UPS can keep them running for a long time. Add a monitor to the battery side and that runtime can drop sharply.

### UPS rules of thumb

- **Don't plug a power strip or surge protector into the UPS's battery outlets.** Stacking surge protection can confuse the UPS and is against most manufacturers' instructions. If you're short on outlets, plug the desk strip into the **wall**, or into a surge-only outlet if the manual allows it.
- **Never put high-draw or motor loads on the UPS**: space heaters, laser printers, vacuum cleaners, or standing-desk motors (unless the manual says otherwise). Laser printers draw large current spikes when they heat up.
- **Leave space for air around the UPS.** A UPS under a desk sits in a dead-air pocket. Keep a gap on every side that has vents, and don't pack cables against the vents.
- **Test it.** Once everything is routed, unplug the UPS from the wall and confirm the internet stays up and the beeping is what you expect. Plug it back in after a minute. Do this once or twice a year.
- **Note the battery date.** Write the install date on a label on the UPS so you know how old the battery is later.

### Mount the power bricks

Power bricks (wall warts and the boxes partway along a laptop cable) cause most of the mess on a desk:

- Stick them to the underside of the desk or the inside of the cable tray with **Velcro strips or 3M Dual Lock**. Don't leave them lying in the tray.
- On a crowded UPS or strip, a **short 1 ft extension cord** (a "power whip") lets a bulky wall wart plug in without covering two outlets.
- The power for the network gear (ONT, gateway, Google Wifi) should stay **easy to reach**, so you can power-cycle the internet without crawling under the desk.

---

## 3. Route the Cables

### Get a cable tray

An **under-desk cable tray** (a metal mesh basket or a solid tray screwed to the underside) is the most useful upgrade here. It gives the UPS, power strip, bricks, and extra cable length somewhere to go. Mount it near the back edge, behind your knees.

![Side view under the desk: UPS mounted with vents clear, power bricks stuck to the underside, a cable tray at the back edge holding the power strip and a service loop, and a spine running down the back leg to the wall outlet with a slack loop near the floor](images/desk-cable-management/under-desk-side-view.svg)

Other useful pieces:

| Tool | Use it for |
|---|---|
| **Adhesive or screw-in cable clips** | Holding single cables along the desk edge or a leg |
| **Raceway / J-channel** | A clean run along the back edge of the desk |
| **Cable spine or split sleeve** | The bundle that runs from the desk down to the floor |
| **Monitor arm cable channels** | Display and power cables up to the monitors |

Use screws instead of adhesive anywhere a cable will be pulled on: adhesive pads let go in warm rooms after a few months.

### Fiber needs care

The fiber patch cable from the wall to the ONT or AT&T gateway is the most fragile cable on the desk:

![Three fiber examples: a gentle curve around a soda can (at least 30 mm radius) is good; a sharp kink and a fiber cinched tight under a zip tie are both bad](images/desk-cable-management/fiber-bends.svg)

- **Don't bend it tightly.** Keep any curve at least about the size of a soda can (roughly 30 mm radius or more). A sharp bend or kink can weaken the signal or break the glass, and you won't see it from the outside.
- **Don't cinch it** with zip ties or tight Velcro. Hold it loosely, or let it run on its own.
- **Leave the connector alone.** Don't pull it out to "tidy" it. A dusty or scratched fiber end causes connection drops that are hard to diagnose.

### Ethernet tips

- Use the **shortest cable that still leaves some slack** (see below). Ten feet of extra Cat6 coiled in the tray is just clutter.
- Slim / thin Ethernet cables (28 AWG) are much easier to route for short desk runs.
- Don't flatten bundles with tight zip ties. Squeezing twisted-pair cable hard can hurt its performance over time.

### Leave a service loop

At each device, leave a little extra length, around **6–12 inches** (a "service loop"), so you can pull the device forward without unplugging it. If you have a **standing desk**, run a test at full height before fastening anything: every cable that goes from the desk to the floor needs enough slack for the full travel range, and must not catch on the frame.

---

## 4. Fasten Without Making It Permanent

![A Velcro strap holding a bundle without crushing it, compared with a tight zip tie pinching the cables; below, two bundles grouped by destination (monitor arm, network gear) with a strap every 6 to 12 inches](images/desk-cable-management/fastening.svg)

- **Use Velcro ties, not zip ties.** They can be reused, they don't crush cables, and adding a cable later means opening one strap instead of cutting several.
- **Bundle by destination, not by type.** Everything going to the monitor arm is one bundle, and everything going to the network gear is another. That way you can remove a device and its cables as one group.
- **Tie every 6–12 inches** along a run. Fewer ties leave sags, and more just slow you down later.
- **Don't fill the tray past about 70–80%.** Leave room for the next device you add.

---

## 5. Getting the Most from Your Labels

You've printed the labels. Here's how to place them so they're useful:

![A cable with the same flag label MON-L at both ends, 1 to 2 inches from each plug; how a flag label folds; a wrap label on a thick power cord; and labels above each UPS outlet with green marks on the battery-backed ones](images/desk-cable-management/label-placement.svg)

- **Label both ends.** A label at the device end only helps you on one side. Under the desk, you need to know which plug in the UPS is which.
- **Place labels about 1–2 inches from the connector.** That's close enough to see what it is, but far enough that it doesn't block the port or wear out when you plug and unplug.
- **Use "flag" labels** (the label folded over the cable so both ends stick to each other) on thin cables, so the text sticks out and can be read from any angle. Wrap-around labels work better on thick power cords.
- **Point the text the same way** on every cable (for example, readable when the plug points down). You'll read them faster.
- **Label power bricks and the UPS outlets too.** A small label next to each UPS outlet ("ONT", "Wifi", "Switch") lets you find what's plugged in where during an outage without tracing anything.
- **Keep the naming consistent.** Name things by device (`ONT`, `GW-ATT`, `WIFI-1`, `MON-L`, `MON-R`), not by cable type (`USB-C`). Shared names matter more than specific ones.
- **Color can help:** a colored stripe or tape on everything powered by the UPS's battery outlets tells you at a glance which devices stay on during an outage.

### Keep a map

Take a photo of the finished setup from under the desk, and keep a short outlet map, either in a note or right here in this guide:

| UPS outlet | Type | Device |
|---|---|---|
| 1 | Battery + surge | _e.g. AT&T gateway_ |
| 2 | Battery + surge | _e.g. Google Wifi (primary)_ |
| 3 | Battery + surge | _e.g. network switch_ |
| 4 | Surge only | _e.g. desk power strip_ |

---

## 6. Order of Work

If you're starting from cables pulled out in a pile, this order avoids redoing work:

1. **Mount the hardware first**: the UPS (done), the cable tray, the power strip, and any power bricks.
2. **Run the power** from the wall to the UPS, then from the UPS to each device. Label as you go.
3. **Run the data cables**, keeping them apart from the power, longest runs first.
4. **Check the slack**: move the monitors, slide the desk, raise and lower it if it's a standing desk.
5. **Fasten everything** with Velcro once it all works.
6. **Test the UPS** by unplugging it from the wall.
7. **Take the photo and update the outlet map.**

---

## Quick Checklist

- [ ] Only network gear is on the UPS battery outlets
- [ ] No power strip plugged into the UPS battery outlets
- [ ] UPS vents are clear
- [ ] Power bricks are stuck down, not lying loose
- [ ] Fiber cable has gentle curves and no ties pulling on it
- [ ] Power and data run on separate paths and cross at right angles
- [ ] Every cable is labeled at both ends
- [ ] UPS outlets are labeled
- [ ] Service loops at each device and enough slack for desk movement
- [ ] Velcro, not zip ties
- [ ] UPS tested by unplugging it from the wall
- [ ] Photo taken and outlet map written down
