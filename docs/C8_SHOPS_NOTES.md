# C8 shops and interiors

| Location | Use |
|---|---|
| Quay Credit | Two ATMs on the plaza sidewalks. Enter a whole dollar amount and deposit or withdraw. Hospital and bail charges still come from cash. |
| Wren Corner Market | Walk through the open front and use the counter. A first-aid kit costs $50 and a protective vest costs $70. Both apply at purchase. The holdup still works with the original controls. |
| Latch & Lead | Use the walk-in armory counter. The Tern costs $165 with a loaded magazine. Kestrel and Tern ammunition cost $30 and $45 a box. A box must fit in reserve. The Kestrel is issued at the start of a new game. |
| Slant Motor Works | Stop upright in the bay as the driver. Repair costs $90 and resets body, engine, tyres and mesh deformation. Each of four finishes costs $120. Police sight can close the bay. |
| Wren Flat Garage | Buy the $240 used Mote at the desk or register the car you drive into the bay. One car can be registered at a time. Park it in the bay and get out. The desk pays $140 for a parked car with an empty trunk. |

Use **J** at the prompt. Shops accept cash. The ATM panel shows both balances. The map and minimap mark ATMs with **$**, the market with **M**, the armory with **A**, the repair bay with **R** and Wren Flat Garage with **G**. The counters and bay geometry stay available on every tier. The tiers select which shelf goods and small ATM details render. The static shops use the existing render and physics schedules. The shop dialog pauses the game and only changes stock and balances in response to a command.

Quick saves and Wren Flat slots share the same world checkpoint. It stores bank and cash, weapons and ammunition, player health and armor, and the registered car’s ID, paint and world pose. Old wallet snapshots restore with an empty bank. Legacy inventories keep both weapons from the previous loadout. Stored cars remain physically parked in the bay. A sale removes the car immediately. A destroyed car loses its registration immediately. Its abandoned wreck is omitted from subsequent checkpoints after the player exits it.

Respraying clears the current wanted level when police lack sight. The wanted system currently tracks one player heat state. B7 can subscribe to `vehicle:resprayed` with the vehicle ID and old and new colours when it adds separate suspect-vehicle memory. Clothing remains a follow-up.
