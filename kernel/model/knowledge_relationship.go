package model

import "strings"

func knowledgeRelationshipID(revision string) string {
	return "relationship:" + resourceHash([]byte(revision))
}

func (s *knowledgeState) relationship(id string) KnowledgeObject {
	link := s.relationships[id]
	link.ID = id
	title := s.fields[link.Field].Name + ": " + link.From + " -> " + link.To
	return KnowledgeObject{ID: id, Kind: "relationship", Title: title, Relationship: &link}
}

func (s *knowledgeState) identity(box, id string) (KnowledgeObject, error) {
	if strings.HasPrefix(id, "capture:") {
		if s.captures[id] == nil {
			return KnowledgeObject{}, ErrBlockNotFound
		}
		return s.captureObject(id), nil
	}
	if strings.HasPrefix(id, "relationship:") {
		if _, ok := s.relationships[id]; !ok {
			if knowledgeID(id) {
				links, err := nativeDatabaseLinks(box)
				if err != nil {
					return KnowledgeObject{}, err
				}
				for _, link := range links {
					if link.ID == id {
						return link.object(), nil
					}
				}
			}
			return KnowledgeObject{}, ErrBlockNotFound
		}
		return s.relationship(id), nil
	}
	return knowledgeIdentity(box, id)
}
