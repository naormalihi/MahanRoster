import { Component, type ReactNode } from "react";
import { Box, Button, Typography } from "@mui/material";
import { reportError } from "../lib/errors";

/** A screen that broke: reported to "מצב המערכת" (3.6.0), and a way back instead of a blank page. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: unknown) {
    reportError(error);
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <Box sx={{ p: 4, textAlign: "center" }}>
        <Typography variant="h6" sx={{ mb: 1 }}>
          משהו השתבש במסך הזה
        </Typography>
        <Typography color="text.secondary" sx={{ mb: 2 }}>
          התקלה נרשמה ותגיע לאחראי השיבוצים.
        </Typography>
        <Button variant="contained" onClick={() => window.location.reload()}>
          רענון
        </Button>
      </Box>
    );
  }
}
