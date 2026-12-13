import {Tournament} from "../../Models/Tournament";
import {isLifecycleHeld} from "../../Backbone/Logic/Internal/LifecyclePolicy";
import {resolveSession} from "../../Modules/Sessions";
import { Router } from "express";
import { ForService, ServiceType } from "../../Modules/Service";
import { readSessionPayload } from "../../Modules/SessionPayload";
import { Match } from "../../Models/Matches";
import { TournamentMatchStatus } from "../../Backbone/Config";

const App = Router();
App.use(ForService(ServiceType.Public));
// gonna add joi validation at some point

App.post("/gameSessionCreate", async (req, res) => {
  try {
    const { gameSessionData, accessToken: AccessToken } = req.body ?? {};

    if (!AccessToken || !gameSessionData) {
      return res.status(400).json({});
    }

    const account=await resolveSession(AccessToken);if(!account)return res.status(401).json({});
    const payload = readSessionPayload(gameSessionData);
    if (!payload) return res.status(400).json({});
    const MatchId = payload.matchId;
    const DatabaseMatch = await Match.findOne({ id: MatchId }).lean();

    if (!DatabaseMatch) {
      return res.status(404).json({});
    }

    if(!DatabaseMatch.users.some(u=>u["@user-id"]===account.UserId))return res.status(403).json({});
    const tour=await Tournament.findOne({TournamentId:DatabaseMatch.tournamentid});
    if(!tour||isLifecycleHeld(tour)||tour.Status!==5||tour.CurrentPhaseId!==DatabaseMatch.phaseid)return res.status(409).json({message:"Tournament not active"});
    const CheckedInUsers = DatabaseMatch.users.filter((u) => u["@checked-in"] === "1");
    // In free-for-all matches team metadata may be absent/stale while the
    // authoritative user and check-in records are already complete.
    const expectedUsers = tour.MaxPlayersPerMatch * tour.PartySize;
    const ready =
      DatabaseMatch.users.length === expectedUsers &&
      (CheckedInUsers.length === expectedUsers ||\n        DatabaseMatch.status === TournamentMatchStatus.GameReady);
    // A sessão só pode abrir uma partida que ainda aguarda o jogo.  Sem essa
    // guarda, repetir gameSessionCreate reabria matches GameFinished/Closed e
    // quebrava eliminação e finalização do torneio.
    const CanStart =
      DatabaseMatch.status === TournamentMatchStatus.WaitingForOpponent ||
      DatabaseMatch.status === TournamentMatchStatus.GameReady;

    if (CanStart && ready) {
      await Match.updateOne({id:MatchId,status:DatabaseMatch.status},{$set:{status:TournamentMatchStatus.GameInProgress}});
      const current=await Match.findOne({id:MatchId}).select("status").lean();if(!current)return res.status(404).json({});DatabaseMatch.status=current.status;
    }

    const SessionId = String(MatchId);
    const Response = { id: SessionId, status: DatabaseMatch.status };

    return res.status(200).json(Response);
  } catch (error) {
    console.error("[gameSessionCreate]", error);
    return res.status(500).json({});
  }
});

export default {
  App,
  DefaultAPI: "/api/v1",
};
