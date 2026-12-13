import { Router } from "express";
import { ForService, ServiceType } from "../Modules/Service";

const App = Router();

App.use(ForService(ServiceType.Public));

App.get("/", (_, res) => res.send("Backbone Feito Pelo OzeonDev"));

App.post("/", (_, res) => res.send("backbone feita pelo OzeonDev"));

export default {
  App,
  DefaultAPI: "/",
};
