# Classboard

## Connect an iPad as a wireless drawing tablet

1. Install Node.js 18 or newer.
2. From this folder, run `npm install` once and then `npm start`.
3. Open `http://127.0.0.1:9000/` on the computer displaying the whiteboard.
4. Choose **Connect my tablet** and scan the QR code with the iPad Camera app.

The tablet toolbar supports pen, highlighter, eraser, lines, arrows, rectangles, circles, triangles, ruler tools, editable tables, text boxes, math and chemistry symbols, lab diagrams, and 3D objects. Inserted items are created on the computer's board, where the teacher can continue editing them. Tablet Undo and Redo use the whiteboard history.

Both devices must be on the same Wi-Fi or private LAN. If the iPad cannot open the link, allow Node.js or port 9000 through Windows Firewall on the **Private networks** profile. Keep the service running while drawing; **Disconnect tablet** ends the session on both devices.

The pairing service is intended for a trusted local network. It uses a unique, unguessable session link and expires inactive sessions after six hours. Do not expose port 9000 to the public internet.
