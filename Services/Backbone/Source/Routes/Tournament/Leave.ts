import {partyLock,removePartyUnlocked} from "../../Modules/TournamentParty";
import {resolveSession} from "../../Modules/Sessions";
import { Router } from "express";
import j from "joi";
import { ValidateBody, ValidateHeaders } from "../../Modules/Middleware";
import { LPUser } from "../../Models/LPUser";
import { BackboneUser } from "../../Models/BackboneUser";
import { Tournament } from "../../Models/Tournament";
import { Match } from "../../Models/Matches";

const App = Router();

const HeaderSchema = j
  .object({
    backbone_app_id: j.string().required().valid("8561191D-03B7-423E-B779-D2F6E77A3A45"),
    "x-unity-version": j.string().required(),
    access_token: j.string().required(),
  })
  .unknown(true);

const BodySchema = j
  .object({
    tournamentId: j.number().integer().min(1).max(Number.MAX_SAFE_INTEGER).required(),
    accessToken: j.string().required(),
  })
  .unknown(true);

/** Removes the local player from an open tournament before bracket start. */
App.post(
  "/tournamentLeave",
  ValidateHeaders(HeaderSchema),
  ValidateBody(BodySchema),
  async (req, res) => {
    try {
      const tournamentId = req.body.tournamentId.toString();
      return await partyLock(tournamentId,async()=>{
      const token = req.body.accessToken.toString();
      const account = await resolveSession(token);
      const tournament = await Tournament.findOne({ TournamentId: tournamentId });

      if (!account || !tournament) return res.status(401).json({ status: 0, tournamentId });
      if (Date.now() >= new Date(tournament.StartTime).getTime()-75000 || [2,3,4,5].includes(tournament.Status))
        return res.status(200).json({ status: 0, tournamentId, message: "Tournament already started" });

      const user = await BackboneUser.findOne({ UserId: account.UserId });
      const info = user?.Tournaments?.get(tournamentId);
      if (!user || !info?.SignedUp)
        return res.status(200).json({ status: 0, tournamentId, message: "User is not signed up" });

      if(info.PartyCode){const removed=await removePartyUnlocked(tournamentId,account.UserId,account.UserId);if(removed.status!==1)return res.status(409).json({status:0,tournamentId,message:"Party state inconsistent"});}
      const deleted=await BackboneUser.updateOne({UserId:account.UserId,["Tournaments."+tournamentId+".SignedUp"]:true},{$unset:{["Tournaments."+tournamentId]:""}});
      if(deleted.modifiedCount!==1)return res.status(409).json({status:0,tournamentId});
      await Tournament.updateOne(
        { TournamentId: tournamentId, CurrentInvites: { $gt: 0 } },
        { $inc: { CurrentInvites: -1 } }
      );

      // Brackets normally do not exist before StartTime, but clean any stale
      // generated match membership so a retry cannot resurrect this player.
      const matches = await Match.find({ tournamentid: tournamentId, "users.@user-id": account.UserId });
      for (const match of matches) {
        match.users = match.users.filter((entry) => entry["@user-id"] !== account.UserId);
        await match.save();
      }

      return res.status(200).json({ status: 1, tournamentId });
      });
    } catch (error) {
      console.error("tournamentLeave error:", error);
      return res.status(500).json({ status: 0, tournamentId: req.body?.tournamentId ?? "" });
    }
  }
);

export default {
  App,
  DefaultAPI: "/api/v1",
};
